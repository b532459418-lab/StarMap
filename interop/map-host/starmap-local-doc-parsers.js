/* StarMap Local Document & Spatial File Pre-Parser (MIT Core · 100% Offline · Zero Dependencies)
 * - GPX 1.1 waypoint/route/track XML parser (lat/lon/ele/time/name/desc)
 * - KML 2.2 Placemark parser (Point, LineString/Polygon centroid, name/description)
 * - Pure-JS PDF text-layer extractor (uncompressed & FlateDecode via Web DecompressionStream)
 *   + scan-density classifier (< 30 effective chars/page => "scanned_pdf")
 * - Unified local Stage 0 file inspector (zero network, zero account required)
 */
(function (root) {
  "use strict";

  function decodeXmlEntities(str) {
    return String(str || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .trim();
  }

  function extractTagText(block, tagName) {
    var re = new RegExp("<(?:[a-z0-9_]+:)?" + tagName + "\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_]+:)?" + tagName + ">", "i");
    var m = re.exec(block);
    return m ? decodeXmlEntities(m[1]).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
  }

  function parseValidNum(raw, min, max) {
    if (raw === null || raw === undefined || String(raw).trim() === "") return null;
    var n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
  }

  function parseGpxText(xmlText) {
    var src = String(xmlText || "");
    if (!/<gpx\b/i.test(src)) {
      return { ok: false, format: "gpx", error: "未识别的 GPX 文件（缺少 <gpx> 根节点）", records: [], tracks: [] };
    }
    var records = [];
    var wptRe = /<wpt\b([^>]*)>([\s\S]*?)<\/wpt>|<wpt\b([^>]*)\/>/gi;
    var m;
    while ((m = wptRe.exec(src)) !== null) {
      var attrs = m[1] || m[3] || "";
      var body = m[2] || "";
      var latM = /\blat\s*=\s*["']([^"']+)["']/i.exec(attrs);
      var lonM = /\blon\s*=\s*["']([^"']+)["']/i.exec(attrs);
      var lat = parseValidNum(latM && latM[1], -90, 90);
      var lon = parseValidNum(lonM && lonM[1], -180, 180);
      var title = extractTagText(body, "name") || ("GPX 航点 #" + (records.length + 1));
      var desc = extractTagText(body, "desc") || extractTagText(body, "cmt");
      var ele = parseValidNum(extractTagText(body, "ele"), -12000, 10000);
      var timeRaw = extractTagText(body, "time");
      var date = timeRaw && /^\d{4}-\d{2}-\d{2}/.test(timeRaw) ? timeRaw.slice(0, 10) : null;
      records.push({
        title: title,
        lat: lat,
        lon: lon,
        elevation: ele,
        date: date,
        note: desc,
        status: "visited",
        extraValues: Object.assign(
          {},
          ele !== null ? { f_elevation: ele } : {},
          date ? { f_date: date } : {}
        )
      });
    }

    var tracks = [];
    var trkRe = /<(trk|rte)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    while ((m = trkRe.exec(src)) !== null) {
      var trkBody = m[2];
      var trkName = extractTagText(trkBody, "name") || ("GPX 轨迹 #" + (tracks.length + 1));
      var trkDesc = extractTagText(trkBody, "desc");
      var pts = [];
      var ptRe = /<(?:trkpt|rtept)\b([^>]*)>/gi;
      var pm;
      while ((pm = ptRe.exec(trkBody)) !== null) {
        var pa = pm[1];
        var pLatM = /\blat\s*=\s*["']([^"']+)["']/i.exec(pa);
        var pLonM = /\blon\s*=\s*["']([^"']+)["']/i.exec(pa);
        var pLat = parseValidNum(pLatM && pLatM[1], -90, 90);
        var pLon = parseValidNum(pLonM && pLonM[1], -180, 180);
        if (pLat !== null && pLon !== null) pts.push([pLon, pLat]);
      }
      if (pts.length > 0) {
        tracks.push({ name: trkName, note: trkDesc, pointCount: pts.length, coordinates: pts });
        var mid = pts[Math.floor(pts.length / 2)];
        records.push({
          title: trkName,
          lat: mid[1],
          lon: mid[0],
          note: trkDesc || ("轨迹点数：" + pts.length),
          status: "visited",
          extraValues: { f_route_points: pts.length }
        });
      }
    }

    return { ok: true, format: "gpx", records: records, tracks: tracks };
  }

  function parseKmlText(xmlText) {
    var src = String(xmlText || "");
    if (!/<kml\b/i.test(src) && !/<Placemark\b/i.test(src)) {
      return { ok: false, format: "kml", error: "未识别的 KML 文件（缺少 <kml> 或 <Placemark>）", records: [] };
    }
    var records = [];
    var pmRe = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
    var m;
    while ((m = pmRe.exec(src)) !== null) {
      var body = m[1];
      var title = extractTagText(body, "name") || ("KML 地点 #" + (records.length + 1));
      var desc = extractTagText(body, "description");
      var coordRaw = extractTagText(body, "coordinates");
      var pts = [];
      if (coordRaw) {
        var tokens = coordRaw.split(/\s+/).filter(Boolean);
        for (var i = 0; i < tokens.length; i += 1) {
          var parts = tokens[i].split(",");
          if (parts.length >= 2) {
            var lon = parseValidNum(parts[0], -180, 180);
            var lat = parseValidNum(parts[1], -90, 90);
            var ele = parts.length >= 3 ? parseValidNum(parts[2], -12000, 10000) : null;
            if (lat !== null && lon !== null) pts.push({ lat: lat, lon: lon, ele: ele });
          }
        }
      }
      var latOut = null;
      var lonOut = null;
      var eleOut = null;
      if (pts.length === 1) {
        latOut = pts[0].lat;
        lonOut = pts[0].lon;
        eleOut = pts[0].ele;
      } else if (pts.length > 1) {
        var sLat = 0, sLon = 0;
        for (var j = 0; j < pts.length; j += 1) { sLat += pts[j].lat; sLon += pts[j].lon; }
        latOut = Number((sLat / pts.length).toFixed(6));
        lonOut = Number((sLon / pts.length).toFixed(6));
      }
      records.push({
        title: title,
        lat: latOut,
        lon: lonOut,
        elevation: eleOut,
        note: desc,
        status: "visited",
        extraValues: eleOut !== null ? { f_elevation: eleOut } : {}
      });
    }
    return { ok: true, format: "kml", records: records };
  }

  /* ========================================================================
     Pure-JS PDF Text-Layer Extractor & Scan-Density Classifier
     ======================================================================== */
  function bytesToLatin1(u8) {
    var out = "";
    var chunk = 8192;
    for (var i = 0; i < u8.length; i += chunk) {
      out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + chunk)));
    }
    return out;
  }

  function decodePdfLiteralString(raw) {
    return String(raw || "")
      .replace(/\\([nrtbf()\\])/g, function (_, ch) {
        if (ch === "n") return "\n";
        if (ch === "r") return "\r";
        if (ch === "t") return "\t";
        return ch;
      })
      .replace(/\\([0-7]{1,3})/g, function (_, oct) {
        return String.fromCharCode(parseInt(oct, 8));
      });
  }

  function extractTextOperatorsFromStream(streamLatin1) {
    var texts = [];
    // Extract BT ... ET text blocks
    var btRe = /\bBT\b([\s\S]*?)\bET\b/g;
    var bm;
    while ((bm = btRe.exec(streamLatin1)) !== null) {
      var block = bm[1];
      var lineParts = [];
      // Single literal string: (Hello) Tj
      var tjRe = /\(((?:\\.|[^\\()])*)\)\s*Tj\b|\[((?:[\s\S]*?))\]\s*TJ\b/g;
      var tm;
      while ((tm = tjRe.exec(block)) !== null) {
        if (tm[1] !== undefined) {
          lineParts.push(decodePdfLiteralString(tm[1]));
        } else if (tm[2] !== undefined) {
          var subRe = /\(((?:\\.|[^\\()])*)\)/g;
          var sm;
          while ((sm = subRe.exec(tm[2])) !== null) {
            lineParts.push(decodePdfLiteralString(sm[1]));
          }
        }
      }
      var joined = lineParts.join("").replace(/\s+/g, " ").trim();
      if (joined) texts.push(joined);
    }
    return texts.join("\n");
  }

  async function maybeInflateBytes(u8) {
    if (typeof DecompressionStream !== "function") return null;
    try {
      var ds = new DecompressionStream("deflate");
      var writer = ds.writable.getWriter();
      writer.write(u8);
      writer.close();
      var reader = ds.readable.getReader();
      var chunks = [];
      var total = 0;
      while (true) {
        var step = await reader.read();
        if (step.done) break;
        chunks.push(step.value);
        total += step.value.byteLength;
        if (total > 8 * 1024 * 1024) break;
      }
      var out = new Uint8Array(total);
      var off = 0;
      for (var i = 0; i < chunks.length; i += 1) {
        out.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
      return out;
    } catch (_) {
      return null;
    }
  }

  async function extractPdfTextLayer(bufferOrBytes, opts) {
    opts = opts || {};
    var minCharsPerPage = Number(opts.minCharsPerPage) || 30;
    var u8 = bufferOrBytes instanceof Uint8Array
      ? bufferOrBytes
      : (bufferOrBytes instanceof ArrayBuffer ? new Uint8Array(bufferOrBytes) : null);
    if (!u8 || u8.byteLength < 8) {
      return { ok: false, format: "pdf", error: "无效 PDF 二进制数据", classification: "invalid", pages: [], text: "" };
    }
    var latin1 = bytesToLatin1(u8);
    if (latin1.indexOf("%PDF-") !== 0 && latin1.indexOf("%PDF-") > 1024) {
      return { ok: false, format: "pdf", error: "文件头不是有效的 %PDF- 格式", classification: "invalid", pages: [], text: "" };
    }

    // Count declared PDF pages (/Type /Page but not /Type /Pages)
    var pageDeclMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
    var declaredPages = pageDeclMatches ? pageDeclMatches.length : 1;

    var streamTexts = [];
    var streamRe = /<<([\s\S]*?)>>\s*stream\r?\n/g;
    var sm;
    while ((sm = streamRe.exec(latin1)) !== null) {
      var dict = sm[1];
      var contentStart = sm.index + sm[0].length;
      var endIdx = latin1.indexOf("endstream", contentStart);
      if (endIdx < 0) break;
      var contentEnd = endIdx;
      while (contentEnd > contentStart && (u8[contentEnd - 1] === 10 || u8[contentEnd - 1] === 13)) {
        contentEnd -= 1;
      }
      var slice = u8.subarray(contentStart, contentEnd);
      var isFlate = /\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(dict);
      var decodedLatin1 = null;
      if (isFlate) {
        var inflated = await maybeInflateBytes(slice);
        if (inflated) decodedLatin1 = bytesToLatin1(inflated);
      } else {
        decodedLatin1 = bytesToLatin1(slice);
      }
      if (decodedLatin1 && decodedLatin1.indexOf("BT") >= 0) {
        var txt = extractTextOperatorsFromStream(decodedLatin1);
        if (txt) streamTexts.push(txt);
      }
    }

    var totalPages = Math.max(declaredPages, streamTexts.length || 1);
    var pages = [];
    var textPageCount = 0;
    for (var p = 0; p < totalPages; p += 1) {
      var pageText = streamTexts[p] || "";
      var effectiveChars = pageText.replace(/\s+/g, "").length;
      if (effectiveChars >= minCharsPerPage) textPageCount += 1;
      pages.push({ pageNumber: p + 1, text: pageText, effectiveChars: effectiveChars });
    }

    var combinedText = pages
      .filter(function (pg) { return pg.text; })
      .map(function (pg) { return "--- Page " + pg.pageNumber + " ---\n" + pg.text; })
      .join("\n\n");
    var totalEffectiveChars = pages.reduce(function (s, pg) { return s + pg.effectiveChars; }, 0);
    var charsPerPage = Number((totalEffectiveChars / totalPages).toFixed(1));
    var textPageRatio = textPageCount / totalPages;
    var classification = (charsPerPage < minCharsPerPage || textPageRatio < 0.3) ? "scanned_pdf" : "text_pdf";

    return {
      ok: true,
      format: "pdf",
      classification: classification,
      needsMultimodalOcr: classification === "scanned_pdf",
      totalPages: totalPages,
      textPageCount: textPageCount,
      charsPerPage: charsPerPage,
      pages: pages,
      text: combinedText
    };
  }

  async function inspectLocalImportFile(input) {
    input = input || {};
    var filename = String(input.filename || "").trim();
    var ext = filename.toLowerCase().split(".").pop() || "";
    var mime = String(input.mimeType || "").toLowerCase();
    var localIO = root.StarMapLocalIO || null;

    if (ext === "gpx" || mime.indexOf("gpx") >= 0) {
      var gpx = parseGpxText(input.text || "");
      return Object.assign({}, gpx, { classification: "structured_local", needsAi: false });
    }
    if (ext === "kml" || mime.indexOf("kml") >= 0) {
      var kml = parseKmlText(input.text || "");
      return Object.assign({}, kml, { classification: "structured_local", needsAi: false });
    }
    if ((ext === "csv" || mime.indexOf("csv") >= 0) && localIO && typeof localIO.parseCsvText === "function") {
      var csv = localIO.parseCsvText(input.text || "");
      return Object.assign({}, csv, { classification: "structured_local", needsAi: !csv.ok });
    }
    if ((ext === "geojson" || ext === "json" || mime.indexOf("json") >= 0) && localIO && typeof localIO.parseGeoJsonText === "function") {
      var gj = localIO.parseGeoJsonText(input.text || "");
      return Object.assign({}, gj, { classification: "structured_local", needsAi: !gj.ok });
    }
    if (ext === "jpg" || ext === "jpeg" || mime === "image/jpeg") {
      var exif = localIO && typeof localIO.parseExifFromJpeg === "function" && input.buffer
        ? localIO.parseExifFromJpeg(input.buffer)
        : { ok: true, hasExif: false, hasGps: false };
      return {
        ok: true,
        format: "jpeg",
        classification: exif.hasGps ? "exif_gps_photo" : "visual_image",
        needsAi: !exif.hasGps,
        exif: exif,
        records: exif.hasGps
          ? [{ title: filename.replace(/\.[^.]+$/, "") || "照片地点", lat: exif.lat, lon: exif.lon, date: exif.capturedDate, note: exif.camera || "" }]
          : []
      };
    }
    if (ext === "pdf" || mime === "application/pdf") {
      var pdf = await extractPdfTextLayer(input.buffer);
      return Object.assign({}, pdf, { needsAi: true });
    }
    return {
      ok: true,
      format: ext || "text",
      classification: "unstructured_text",
      needsAi: true,
      text: String(input.text || "")
    };
  }

  function extractGeoLinesFromPdfText(text) {
    var lines = String(text || "").split(/\r?\n/);
    var out = [];
    var seen = new Set();
    var coordRe = /(-?\d{1,2}\.\d{3,})\s*[,，]\s*(-?\d{1,3}\.\d{3,})/;
    for (var i = 0; i < lines.length; i += 1) {
      var raw = lines[i].trim();
      if (!raw || /^---\s*Page\s+\d+\s*---$/i.test(raw)) continue;
      var m = coordRe.exec(raw);
      if (!m) continue;
      var lat = parseValidNum(m[1], -90, 90);
      var lon = parseValidNum(m[2], -180, 180);
      if (lat === null || lon === null) continue;
      var before = raw.slice(0, m.index).trim();
      var cleaned = before
        .replace(/^(?:page\s+[a-z0-9]+\s*[:：\-–—]\s*)/i, "")
        .replace(/^[\d.\-•*)\]]+\s*/, "")
        .replace(/[:：\-–—(,，\s]+$/, "")
        .trim();
      if (cleaned.indexOf(":") > 0 && cleaned.length > 36) {
        var afterColon = cleaned.slice(cleaned.indexOf(":") + 1).trim();
        if (afterColon.length >= 4) cleaned = afterColon;
      }
      var title = cleaned || ("PDF 提取坐标 #" + (out.length + 1));
      var key = title.toLowerCase() + "|" + lat.toFixed(4) + "|" + lon.toFixed(4);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        title: title,
        lat: lat,
        lon: lon,
        note: raw,
        status: "queued"
      });
    }
    return out;
  }

  root.StarMapLocalDocParsers = {
    parseGpxText: parseGpxText,
    parseKmlText: parseKmlText,
    extractPdfTextLayer: extractPdfTextLayer,
    extractGeoLinesFromPdfText: extractGeoLinesFromPdfText,
    inspectLocalImportFile: inspectLocalImportFile
  };
})(typeof globalThis !== "undefined" ? globalThis : window);

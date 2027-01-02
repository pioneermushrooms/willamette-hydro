/*
 * Basin precipitation for each USACE project: recent rain, rain/stop timing and the forecast.
 *
 *   Model (past + forecast): Open-Meteo forecast API (CORS *, no key), hourly precipitation
 *     (in, sum over the preceding hour), freezing level and 2 m temperature, at two points per
 *     project (near the dam and in the upper basin), averaged. Past hours are the weather model's
 *     own analysis/short-range forecast, NOT gauge or radar measurements.
 *       https://api.open-meteo.com/v1/forecast?latitude=a,b&longitude=c,d&hourly=precipitation,...
 *     Windows longer than 92 days: Open-Meteo archive (ERA5 reanalysis), daily sums, ~5-day lag.
 *   Measured: NRCS SNOTEL hourly accumulated precipitation (PREC) at the stations in the same
 *     basin (js/snotel.js list), where there are any. High-elevation gauges; they catch snow too.
 *
 * Basin points and drainage areas are approximate (hand-placed, rounded published areas); the
 * volume figure is rain that fell on the basin, not runoff.
 * Browser: window.HYDRO.weather. Node: module.exports (for check.js).
 */
(function (root, factory) {
  var H = typeof module === 'object' && module.exports ? Object.assign({}, require('./data.js'), { snotel: require('./snotel.js') }) : root.HYDRO;
  var api = factory(H);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HYDRO.weather = api;
})(typeof self !== 'undefined' ? self : this, function (H) {
  'use strict';

  var BASE = 'https://api.open-meteo.com/v1/forecast';
  var ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
  var AWDB = 'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data';
  var HOUR = 3600000, DAY = 24 * HOUR;
  var TTL = 15 * 60000;
  var WET = 0.01;       // in/hr: an hour at or above this counts as raining
  var DRY_GAP = 6;      // hours: this many dry hours in a row separate two rain events
  var ACFT_PER_IN_SQMI = 53.33;   // 1 inch over 1 sq mi
  var CFS_DAY_ACFT = 1.9835;      // 1 cfs for 24 h

  // Two points per project: [near the dam], [upper basin]. Areas: drainage above the dam, sq mi (approx.).
  // snotel: basin name in js/snotel.js whose stations are compared (null = none in that basin).
  var BASINS = {
    HCR: { area: 389, pts: [[43.71, -122.42], [43.55, -122.28]], snotel: 'Middle Fork Willamette' },
    LOP: { area: 991, pts: [[43.80, -122.55], [43.62, -122.30]], snotel: 'Middle Fork Willamette' },
    DEX: { area: 996, pts: [[43.80, -122.55], [43.62, -122.30]], snotel: 'Middle Fork Willamette' },
    FAL: { area: 184, pts: [[43.95, -122.75], [43.93, -122.58]], snotel: 'Middle Fork Willamette' },
    GPR: { area: 277, pts: [[44.45, -122.55], [44.42, -122.35]], snotel: null },
    CGR: { area: 208, pts: [[44.13, -122.24], [43.98, -122.17]], snotel: 'McKenzie' },
    BLU: { area: 88, pts: [[44.17, -122.33], [44.23, -122.24]], snotel: 'McKenzie' },
    FRN: { area: 252, pts: [[44.12, -123.30], [44.00, -123.38]], snotel: null },
    COT: { area: 104, pts: [[43.72, -123.05], [43.62, -122.98]], snotel: 'Coast Fork Willamette' },
    DOR: { area: 265, pts: [[43.78, -122.96], [43.70, -122.75]], snotel: 'Coast Fork Willamette' },
    DET: { area: 438, pts: [[44.72, -122.22], [44.66, -121.95]], snotel: null },
    BCL: { area: 451, pts: [[44.75, -122.28], [44.72, -122.22]], snotel: null },
    FOS: { area: 494, pts: [[44.41, -122.62], [44.38, -122.40]], snotel: null }
  };
  var CODES = Object.keys(BASINS);

  function pointList(codes) {
    var lat = [], lon = [];
    codes.forEach(function (c) { BASINS[c].pts.forEach(function (p) { lat.push(p[0]); lon.push(p[1]); }); });
    return 'latitude=' + lat.join(',') + '&longitude=' + lon.join(',');
  }

  function url(codes, pastDays, fcDays) {
    return BASE + '?' + pointList(codes) + '&hourly=precipitation,freezing_level_height,temperature_2m,weather_code,is_day,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m' +
      '&precipitation_unit=inch&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime&timezone=GMT' +
      '&past_days=' + (pastDays == null ? 3 : pastDays) + '&forecast_days=' + (fcDays == null ? 3 : fcDays);
  }

  function archiveUrl(code, start, end) {
    var d = function (t) { return new Date(t).toISOString().slice(0, 10); };
    return ARCHIVE + '?' + pointList([code]) + '&daily=precipitation_sum&precipitation_unit=inch&timeformat=unixtime&timezone=GMT' +
      '&start_date=' + d(start) + '&end_date=' + d(end);
  }

  // Average the points of each project. key: 'hourly' | 'daily'. -> { CODE: { t[], p[], fz[], temp[] } }
  function parse(j, codes, key) {
    var arr = Array.isArray(j) ? j : [j], out = {}, k = 0;
    key = key || 'hourly';
    codes.forEach(function (c) {
      var n = BASINS[c].pts.length, parts = arr.slice(k, k + n).filter(function (x) { return x && x[key] && x[key].time; });
      k += n;
      if (!parts.length) return;
      var base = parts[0][key], s = { t: [], p: [], fz: [], temp: [], wc: [], day: [], cc: [], ws: [], wg: [], wd: [] };
      var pk = key === 'daily' ? 'precipitation_sum' : 'precipitation';
      var avg = function (name, i, scale) {
        var sum = 0, m = 0;
        parts.forEach(function (x) { var v = x[key][name] && x[key][name][i]; if (v != null && isFinite(v)) { sum += +v; m++; } });
        return m ? (sum / m) * (scale || 1) : null;
      };
      // Freezing level in ft. Open-Meteo reports it in the request's length unit: with precipitation_unit=inch (as here)
      // it is already in feet (hourly_units "ft"); only a metric response ("m") needs converting. Verified 2026-12-04.
      var fzUnit = parts[0][key + '_units'] && parts[0][key + '_units'].freezing_level_height, fzScale = fzUnit === 'm' ? 3.28084 : 1;
      base.time.forEach(function (ts, i) {
        var p = avg(pk, i);
        if (p == null) return;
        s.t.push(ts * 1000); s.p.push(Math.max(0, p));
        s.fz.push(avg('freezing_level_height', i, fzScale)); s.temp.push(avg('temperature_2m', i));
        // Weather code: the most significant of the points (WMO codes rise with severity).
        var wc = null;
        parts.forEach(function (x) { var c = x[key].weather_code && x[key].weather_code[i]; if (c != null && isFinite(c) && (wc == null || +c > wc)) wc = +c; });
        s.wc.push(wc); s.day.push(parts[0][key].is_day ? parts[0][key].is_day[i] : null); s.cc.push(avg('cloud_cover', i));
        // Wind (mph, 10 m): mean speed of the points, the highest gust, and the vector-mean direction.
        var gust = null, ux = 0, uy = 0, nd = 0;
        parts.forEach(function (x) {
          var g = x[key].wind_gusts_10m && x[key].wind_gusts_10m[i], d = x[key].wind_direction_10m && x[key].wind_direction_10m[i], sp = x[key].wind_speed_10m && x[key].wind_speed_10m[i];
          if (g != null && isFinite(g) && (gust == null || +g > gust)) gust = +g;
          if (d != null && isFinite(d)) { var wgt = sp != null && isFinite(sp) ? Math.max(+sp, 0.1) : 1; ux += wgt * Math.sin(d * Math.PI / 180); uy += wgt * Math.cos(d * Math.PI / 180); nd++; }
        });
        s.ws.push(avg('wind_speed_10m', i)); s.wg.push(gust); s.wd.push(nd ? (Math.atan2(ux, uy) * 180 / Math.PI + 360) % 360 : null);
      });
      out[c] = s;
    });
    return out;
  }

  /*
   * Whole-basin outlook: rain past 24 h and next 24 / 72 / 96 h (in), averaged over the reservoir basins by
   * their LOCAL drainage area (Lookout Point's area includes Hills Creek's, Dexter's Lookout Point's, Big Cliff's
   * Detroit's, Foster's Green Peter's — each counted once), and one condition for the next 24 h for the icon.
   * -> { past24, next24, next72, next96, horizon (h of forecast left), raining (basins wet now), n, cond } or null.
   */
  var UPSTREAM = { LOP: 'HCR', DEX: 'LOP', BCL: 'DET', FOS: 'GPR' };
  function localArea(c) { var a = BASINS[c].area, u = UPSTREAM[c]; return Math.max(1, a - (u && BASINS[u] ? BASINS[u].area : 0)); }
  function basinOutlook(series, now) {
    var W = 0, acc = { past24: 0, next24: 0, next72: 0, next96: 0 }, n = 0, raining = 0, horizon = Infinity;
    var thunder = false, snowP = 0, wetP = 0, cc = 0, ccN = 0;
    CODES.forEach(function (c) {
      var s = series && series[c];
      if (!s || !s.t.length || s.t[0] > now) return;
      var w = localArea(c);
      W += w; n++;
      acc.past24 += w * sumBetween(s, now - DAY, now);
      acc.next24 += w * sumBetween(s, now, now + DAY);
      acc.next72 += w * sumBetween(s, now, now + 3 * DAY);
      acc.next96 += w * sumBetween(s, now, now + 4 * DAY);
      horizon = Math.min(horizon, (s.t[s.t.length - 1] - now) / HOUR);
      var iNow = -1;
      for (var i = 0; i < s.t.length; i++) {
        if (s.t[i] <= now) { iNow = i; continue; }
        if (s.t[i] > now + DAY) break;
        if (s.wc && s.wc[i] >= 95) thunder = true;
        if (s.p[i] >= WET) { wetP += w * s.p[i]; if (s.temp[i] != null && s.temp[i] <= 32) snowP += w * s.p[i]; }
        if (s.cc && s.cc[i] != null) { cc += s.cc[i]; ccN++; }
      }
      if (iNow >= 0 && (s.p[iNow] >= WET || (iNow > 0 && s.p[iNow - 1] >= WET))) raining++;
    });
    if (!W) return null;
    var r = { past24: acc.past24 / W, next24: acc.next24 / W, next72: acc.next72 / W, next96: acc.next96 / W, horizon: horizon, raining: raining, n: n };
    var k = thunder && r.next24 >= 0.05 ? 'thunder' : r.next24 >= 0.05 ? (snowP > wetP / 2 ? 'snow' : 'rain') : r.next24 >= 0.01 ? 'drizzle'
      : ccN ? (cc / ccN > 80 ? 'cloudy' : cc / ccN > 30 ? 'partly' : 'clear') : null;
    var LABEL = { clear: 'Clear', partly: 'Partly cloudy', cloudy: 'Cloudy', drizzle: 'Showers', rain: 'Rain', snow: 'Snow', thunder: 'Thunderstorms' };
    r.cond = k ? { key: k, label: LABEL[k], night: false, wet: /drizzle|rain|snow|thunder/.test(k) } : null;
    return r;
  }

  function sumBetween(s, a, b) {   // hours stamped in (a, b]
    var x = 0;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b) x += s.p[i];
    return x;
  }

  /*
   * Rain picture at `now` from one hourly series:
   *   past6/past24/past72, next6/next24/next72 (in), rateNow (in in the latest complete hour),
   *   raining (any wet hour in the last 2 h), event: { start, end (null while ongoing), total },
   *   nextStart (first wet hour ahead when dry now), ends (first hour followed by DRY_GAP dry
   *   hours, forecast, while raining), fzNow (ft), tempNow (°F).
   */
  function summarize(s, now, area) {
    if (!s || !s.t.length) return null;
    var iNow = -1;
    for (var i = 0; i < s.t.length; i++) if (s.t[i] <= now) iNow = i;
    if (iNow < 0) return null;
    var r = {
      past6: sumBetween(s, now - 6 * HOUR, now), past24: sumBetween(s, now - DAY, now), past72: sumBetween(s, now - 3 * DAY, now),
      next6: sumBetween(s, now, now + 6 * HOUR), next24: sumBetween(s, now, now + DAY), next72: sumBetween(s, now, now + 3 * DAY),
      rateNow: s.p[iNow], tNow: s.t[iNow], fzNow: s.fz[iNow], tempNow: s.temp[iNow],
      wcNow: s.wc ? s.wc[iNow] : null, dayNow: s.day ? s.day[iNow] : null, ccNow: s.cc ? s.cc[iNow] : null,
      wind: windSummary(s, iNow, now),
      raining: s.p[iNow] >= WET || (iNow > 0 && s.p[iNow - 1] >= WET),
      event: null, nextStart: null, ends: null, horizon: s.t[s.t.length - 1]
    };
    // Most recent event at or before now: walk back to the last wet hour, then to the start of its run.
    var last = -1;
    for (i = iNow; i >= 0 && s.t[i] > now - 3 * DAY; i--) if (s.p[i] >= WET) { last = i; break; }
    if (last >= 0) {
      var start = last, dry = 0;
      for (i = last - 1; i >= 0; i--) {
        if (s.p[i] >= WET) { start = i; dry = 0; } else if (++dry >= DRY_GAP) break;
      }
      var ongoing = iNow - last < DRY_GAP;
      var tot = 0;
      for (i = start; i <= iNow; i++) tot += s.p[i];
      // A run that begins at the first hour returned may have started earlier.
      r.event = { start: s.t[start] - HOUR, end: ongoing ? null : s.t[last], total: tot, openStart: start === 0 && dry < DRY_GAP };
    }
    // Forecast: when it ends (if raining) or next starts (if dry).
    if (r.event && !r.event.end) {
      var lastWet = iNow, d2 = 0;
      for (i = iNow + 1; i < s.t.length; i++) {
        if (s.p[i] >= WET) { lastWet = i; d2 = 0; } else if (++d2 >= DRY_GAP) break;
      }
      r.ends = d2 >= DRY_GAP ? s.t[lastWet] : null;   // null: still raining at the forecast horizon
    } else {
      for (i = iNow + 1; i < s.t.length; i++) if (s.p[i] >= WET) { r.nextStart = s.t[i] - HOUR; break; }
    }
    if (area) {
      r.area = area;
      r.vol24 = r.past24 * area * ACFT_PER_IN_SQMI;                 // ac-ft fell on the basin
      r.vol24cfs = r.vol24 / CFS_DAY_ACFT;                         // same, as a 24-h mean flow
      r.volNext24 = r.next24 * area * ACFT_PER_IN_SQMI;
      r.volNext24cfs = r.volNext24 / CFS_DAY_ACFT;
    }
    return r;
  }

  // NWS Portland wind criteria (reference for the colour only): advisory = sustained 31–39 mph or
  // gusts 46–57; high wind warning = sustained ≥ 40 or gusts ≥ 58.
  function windLevel(speed, gust) {
    if ((speed != null && speed >= 40) || (gust != null && gust >= 58)) return 'warning';
    if ((speed != null && speed >= 31) || (gust != null && gust >= 46)) return 'advisory';
    if (gust != null && gust >= 30) return 'breezy';
    return 'calm';
  }
  var COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  function compass(deg) { return deg == null ? '' : COMPASS[Math.round(deg / 22.5) % 16]; }

  // Wind now (latest complete hour), the strongest gust in the past 24 h, and the strongest in the
  // next 24 h and 72 h with their times.
  function windSummary(s, iNow, now) {
    if (!s.ws || iNow < 0 || s.ws[iNow] == null) return null;
    var peak = function (a, b) {
      var best = null;
      for (var i = 0; i < s.t.length; i++) if (s.t[i] > a && s.t[i] <= b && s.wg[i] != null && (!best || s.wg[i] > best.gust)) best = { gust: s.wg[i], t: s.t[i], speed: s.ws[i], dir: s.wd[i] };
      return best;
    };
    var w = { speed: s.ws[iNow], gust: s.wg[iNow], dir: s.wd[iNow], from: compass(s.wd[iNow]), past24: peak(now - DAY, now), next24: peak(now, now + DAY), next72: peak(now, now + 3 * DAY) };
    w.level = windLevel(w.speed, w.gust);
    if (w.next24) w.next24.level = windLevel(w.next24.speed, w.next24.gust);
    if (w.next72) w.next72.level = windLevel(w.next72.speed, w.next72.gust);
    return w;
  }

  /*
   * Current condition for the icon: { key, label } from the WMO weather code of the latest hour
   * (falling back to precipitation, temperature and cloud cover when there is no code).
   * keys: clear, partly, cloudy, fog, drizzle, rain, freezing, snow, thunder.
   */
  function condition(w) {
    if (!w) return null;
    var c = w.wcNow, night = w.dayNow === 0;
    var k = c == null ? null
      : c >= 95 ? 'thunder' : c === 85 || c === 86 || (c >= 71 && c <= 77) ? 'snow' : c === 56 || c === 57 || c === 66 || c === 67 ? 'freezing'
        : (c >= 61 && c <= 65) || (c >= 80 && c <= 82) ? 'rain' : c >= 51 && c <= 55 ? 'drizzle' : c === 45 || c === 48 ? 'fog'
          : c === 3 ? 'cloudy' : c === 2 || c === 1 ? 'partly' : 'clear';
    if (!k) k = w.rateNow >= WET ? (w.tempNow != null && w.tempNow <= 32 ? 'snow' : 'rain') : w.ccNow == null ? null : w.ccNow > 80 ? 'cloudy' : w.ccNow > 30 ? 'partly' : 'clear';
    if (!k) return null;
    var LABEL = { clear: night ? 'Clear' : 'Sunny', partly: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog', drizzle: 'Drizzle', rain: 'Rain', freezing: 'Freezing rain', snow: 'Snow', thunder: 'Thunderstorms' };
    return { key: k, label: LABEL[k], night: night, wet: /drizzle|rain|freezing|snow|thunder/.test(k) };
  }

  // ---- SNOTEL hourly accumulated precipitation (measured) --------------------------------------

  // AWDB hourly dates are station local standard time (PST, UTC−8) as "YYYY-MM-DD HH:mm".
  function pstMs(d) { var m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(String(d)); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4] + 8, +m[5]) : NaN; }

  function snotelUrl(triplets, now) {
    var t = now || Date.now(), d = function (x) { return new Date(x - 8 * HOUR).toISOString().slice(0, 10); };
    return AWDB + '?stationTriplets=' + triplets.join(',') + '&elements=PREC&duration=HOURLY&beginDate=' + d(t - 4 * DAY) + '&endDate=' + d(t + DAY);
  }

  // -> { triplet: { t[], acc[] } } (accumulated precipitation, in)
  function parseSnotel(j) {
    var out = {};
    (Array.isArray(j) ? j : []).forEach(function (st) {
      var s = { t: [], acc: [] };
      (st.data || []).forEach(function (d) {
        if (!d.stationElement || d.stationElement.elementCode !== 'PREC') return;
        (d.values || []).forEach(function (x) {
          var t = pstMs(x && x.date);
          if (x && x.value != null && isFinite(x.value) && isFinite(t)) { s.t.push(t); s.acc.push(+x.value); }
        });
      });
      out[st.stationTriplet] = s;
    });
    return out;
  }

  // Measured precipitation over the last `hours` from an accumulation series (gauge jitter clipped at 0).
  function accumDiff(s, now, hours) {
    if (!s || s.t.length < 2) return null;
    var iEnd = -1, iStart = -1;
    for (var i = 0; i < s.t.length; i++) { if (s.t[i] <= now) iEnd = i; if (s.t[i] <= now - hours * HOUR) iStart = i; }
    if (iEnd < 0 || iStart < 0 || s.t[iEnd] < now - 3 * HOUR) return null;
    return { v: Math.max(0, s.acc[iEnd] - s.acc[iStart]), t: s.t[iEnd] };
  }

  function stationsFor(code) {
    var b = BASINS[code], SN = H.snotel;
    return b && b.snotel && SN ? SN.STATIONS.filter(function (s) { return s.basin === b.snotel; }) : [];
  }

  // ---- Loading ------------------------------------------------------------------------------

  var cache = null, snoCache = null;

  // All projects, past 3 days + 3-day forecast. Never rejects: { fetchedAt, basins: { CODE: series }, error }.
  function load(opts) {
    opts = opts || {};
    if (!opts.force && cache && (cache.then || Date.now() - cache.fetchedAt < TTL)) return cache.then ? cache : Promise.resolve(cache);
    var p = H.http.fetchJson(url(CODES, 3, 5), {}, 30000, 2).then(function (j) {
      cache = { fetchedAt: Date.now(), basins: parse(j, CODES), error: null };
      return cache;
    }, function (err) { cache = null; return { fetchedAt: Date.now(), basins: {}, error: err.message || 'failed' }; });
    cache = p;
    return p;
  }

  // SNOTEL hourly PREC for every listed station. Never rejects: { fetchedAt, stations, error }.
  function loadSnotel(opts) {
    opts = opts || {};
    if (!H.snotel) return Promise.resolve({ fetchedAt: Date.now(), stations: {}, error: 'no SNOTEL list' });
    if (!opts.force && snoCache && (snoCache.then || Date.now() - snoCache.fetchedAt < TTL)) return snoCache.then ? snoCache : Promise.resolve(snoCache);
    var trip = H.snotel.STATIONS.map(function (s) { return s.triplet; });
    var p = H.http.fetchJson(snotelUrl(trip), {}, 30000, 2).then(function (j) {
      snoCache = { fetchedAt: Date.now(), stations: parseSnotel(j), error: null };
      return snoCache;
    }, function (err) { snoCache = null; return { fetchedAt: Date.now(), stations: {}, error: err.message || 'failed' }; });
    snoCache = p;
    return p;
  }

  // Weather at arbitrary single points (river gauges): [{ id, lat, lon }] -> { fetchedAt, points: { id: series }, error }.
  // Same hourly fields as the basins (past 3 days + 3-day forecast); one request for all points.
  var ptCache = {};
  function loadPoints(pts, opts) {
    opts = opts || {};
    pts = (pts || []).filter(function (p) { return p && isFinite(p.lat) && isFinite(p.lon); });
    if (!pts.length) return Promise.resolve({ fetchedAt: Date.now(), points: {}, error: 'no coordinates' });
    var key = pts.map(function (p) { return p.id; }).join(','), c = ptCache[key];
    if (!opts.force && c && (c.then || Date.now() - c.fetchedAt < TTL)) return c.then ? c : Promise.resolve(c);
    var lat = pts.map(function (p) { return (+p.lat).toFixed(3); }).join(','), lon = pts.map(function (p) { return (+p.lon).toFixed(3); }).join(',');
    var u = BASE + '?latitude=' + lat + '&longitude=' + lon + '&hourly=precipitation,freezing_level_height,temperature_2m,weather_code,is_day,cloud_cover,wind_speed_10m,wind_gusts_10m,wind_direction_10m' +
      '&precipitation_unit=inch&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime&timezone=GMT&past_days=3&forecast_days=3';
    // Reuse the basin parser with one "point" per id.
    var fake = {};
    pts.forEach(function (p) { fake[p.id] = { pts: [[p.lat, p.lon]] }; });
    var pr = H.http.fetchJson(u, {}, 30000, 2).then(function (j) {
      var saved = BASINS; BASINS = fake;
      try { var out = parse(j, pts.map(function (p) { return p.id; })); } finally { BASINS = saved; }
      ptCache[key] = { fetchedAt: Date.now(), points: out, error: null };
      return ptCache[key];
    }, function (err) { delete ptCache[key]; return { fetchedAt: Date.now(), points: {}, error: err.message || 'failed' }; });
    ptCache[key] = pr;
    return pr;
  }

  // ---- Basin pressure (the Weather page's pressure chart) ----
  // Mean sea-level pressure, hPa, averaged over one point per dam basin (at most 4, spread over the basin): past 2 days
  // and 7 days ahead. Its own small request (pressure only), so the board's weather request stays as it is.
  function pressurePts() { return CODES.filter(function (c, i) { return i % Math.max(1, Math.floor(CODES.length / 4)) === 0; }).slice(0, 4).map(function (c) { return BASINS[c].pts[0]; }); }
  function pressureUrl(pts) {
    return BASE + '?latitude=' + pts.map(function (p) { return p[0]; }).join(',') + '&longitude=' + pts.map(function (p) { return p[1]; }).join(',') +
      '&hourly=pressure_msl&timeformat=unixtime&timezone=GMT&past_days=2&forecast_days=7';
  }
  // -> { t[], v[] hPa } (mean of the points per hour), or null
  function parsePressure(j) {
    var arr = (Array.isArray(j) ? j : [j]).filter(function (x) { return x && x.hourly && x.hourly.time && x.hourly.pressure_msl; });
    if (!arr.length) return null;
    var out = { t: [], v: [] };
    arr[0].hourly.time.forEach(function (ts, i) {
      var sum = 0, m = 0;
      arr.forEach(function (x) { var v = x.hourly.pressure_msl[i]; if (v != null && isFinite(v)) { sum += +v; m++; } });
      if (m) { out.t.push(ts * 1000); out.v.push(sum / m); }
    });
    return out.t.length ? out : null;
  }
  // Fast falls: hours where pressure dropped more than `drop` hPa over the previous `hours` h (default 3 hPa / 3 h).
  // -> [{ a, b (ms, the stretch), fall (largest drop, hPa) }]
  function pressureFalls(s, drop, hours) {
    drop = drop == null ? 3 : drop; hours = hours || 3;
    var out = [], cur = null;
    if (!s || !s.t) return out;
    for (var i = 0; i < s.t.length; i++) {
      var j = i; while (j > 0 && s.t[i] - s.t[j - 1] <= hours * HOUR) j--;
      var d = s.t[i] - s.t[j] >= hours * HOUR - 1 ? s.v[j] - s.v[i] : 0;
      if (d > drop) { if (cur && s.t[j] <= cur.b) { cur.b = s.t[i]; cur.fall = Math.max(cur.fall, d); } else { cur = { a: s.t[j], b: s.t[i], fall: d }; out.push(cur); } }
    }
    return out;
  }
  var prCache = null;
  function loadPressure(opts) {
    opts = opts || {};
    if (!opts.force && prCache && (prCache.then || Date.now() - prCache.fetchedAt < TTL)) return prCache.then ? prCache : Promise.resolve(prCache);
    var pr = H.http.fetchJson(pressureUrl(pressurePts()), {}, 30000, 2).then(function (j) {
      prCache = { fetchedAt: Date.now(), s: parsePressure(j), error: null };
      return prCache;
    }, function (err) { prCache = null; return { fetchedAt: Date.now(), s: null, error: err.message || 'failed' }; });
    prCache = pr;
    return pr;
  }

  // Strip series for one project over [start, end]: hourly (≤ 92 days back) or daily (archive).
  // An `end` in the future also returns the forecast hours up to it (at most 16 days ahead).
  function loadRange(code, start, end) {
    var now = Date.now(), back = Math.ceil((now - start) / DAY) + 1;
    if (back <= 92) {
      return H.http.fetchJson(url([code], back, fcDaysFor(end, now)), {}, 45000, 2).then(function (j) {
        var s = parse(j, [code])[code];
        return { s: s, hourly: true, src: 'Open-Meteo weather model, hourly precipitation, basin mean of ' + BASINS[code].pts.length + ' points (model, not gauges)' };
      });
    }
    return H.http.fetchJson(archiveUrl(code, start, Math.min(end, Date.now() - DAY)), {}, 60000, 2).then(function (j) {
      var s = parse(j, [code], 'daily')[code];
      if (s) s.t = s.t.map(function (t) { return t + DAY; });   // daily sum stamped at the end of its day
      return { s: s, hourly: false, src: 'Open-Meteo archive (ERA5 reanalysis), daily precipitation, basin mean (model; ~5-day lag)' };
    });
  }

  // forecast_days for a window ending at `end`: 1 (today) when it ends now, else enough to reach it.
  function fcDaysFor(end, now) { return end > now ? Math.min(16, Math.ceil((end - now) / DAY) + 1) : 1; }

  function pageUrl(code) {
    var p = BASINS[code] && BASINS[code].pts[1];
    return p ? 'https://open-meteo.com/en/docs#latitude=' + p[0] + '&longitude=' + p[1] + '&hourly=precipitation&precipitation_unit=inch&past_days=3' : null;
  }
  function nwsUrl(code) {
    var p = BASINS[code] && BASINS[code].pts[1];
    return p ? 'https://forecast.weather.gov/MapClick.php?lat=' + p[0] + '&lon=' + p[1] : null;
  }

  // ---- Weather page data (data/weather/, data/geo/; scripts/weather-fetch.js every 6 h) --------------------------------
  // -> Promise of the parsed file, or null when it cannot be read. models / ensemble / ar / verify / snotel; geo: 'huc8' or
  // 'project-basins'.
  var pageCache = {};
  function pageData(name) {
    // another basin (js/basin-ui.js) reads the same files from its own data directory
    var D = H && H.basinDir ? H.basinDir() : 'data/';
    var file = name === 'huc8' ? (D === 'data/' ? 'data/geo/willamette-huc8.json' : D + 'geo/huc8.json') : name === 'project-basins' ? D + 'geo/project-basins.json' : name === 'models-archive' ? D + 'forecast-archive/models.json' : D + 'weather/' + name + '.json';
    if (pageCache[file]) return pageCache[file];
    var p;
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      p = new Promise(function (res) { require('fs').readFile(require('path').join(__dirname, '..', file), 'utf8', function (e, s) { res(e ? null : JSON.parse(s)); }); });
    } else p = H.http.fetchJson(file + '?t=' + Math.floor(Date.now() / 600000), {}, 20000, 2).then(null, function () { return null; });
    return (pageCache[file] = p);
  }
  // Area-weighted value for a group of project basins from a { CODE: number } map (e.g. the 72 h totals).
  function groupValue(codes, byCode) {
    var w = 0, t = 0;
    codes.forEach(function (c) { var v = byCode[c]; if (v == null) return; var k = localArea(c); w += k; t += k * v; });
    return w ? t / w : null;
  }

  // Median over the models of each model's rain total (in) for [a, b) from per-model 6-h blocks
  // ({ start, models: { m: [..] } }: models.json basins[CODE].blocks, or an issue in forecast-archive/models.json). Only
  // blocks wholly inside the window count and a model needs all of them, so "now" and "was" cover the same hours.
  function medianWindow(bl, a, b) {
    if (!bl || !bl.models) return null;
    var tots = [];
    Object.keys(bl.models).forEach(function (m) {
      var v = bl.models[m], t = 0, n = 0, need = 0;
      for (var k = 0; k < v.length; k++) { var s0 = bl.start + k * 6 * HOUR; if (s0 >= a && s0 + 6 * HOUR <= b) { need++; if (v[k] != null) { t += v[k]; n++; } } }
      if (need && n === need) tots.push(t);
    });
    if (!tots.length) return null;
    tots.sort(function (x, y) { return x - y; });
    var mid = tots.length >> 1, med = tots.length % 2 ? tots[mid] : (tots[mid - 1] + tots[mid]) / 2;
    return Math.round(med * 100) / 100;
  }
  // The archived run to compare with: the newest at least `hours` older than models.json's latestRun (or its time).
  function wasIssue(archive, latestRun, hours) {
    var best = null, cut = (latestRun || Date.now()) - (hours - 1) * HOUR;
    ((archive && archive.issues) || []).forEach(function (x) { var t = x.latestRun || x.t0; if (t <= cut && (!best || t > (best.latestRun || best.t0))) best = x; });
    return best;
  }

  // Rain impact scale (the board's rain column, the Weather page's basin table): an amount (in, 24 h) -> tier 0..4,
  // drawn bolder and brighter as it grows. Roughly trace, light, moderate, heavy, very heavy for a Cascade basin day.
  var RAIN_TIERS = [0.05, 0.25, 0.75, 1.5];
  function rainTier(v) { if (v == null) return 0; var k = 0; while (k < RAIN_TIERS.length && v >= RAIN_TIERS[k]) k++; return k; }
  function inch(v) { return v == null ? '—' : v < 0.005 ? '0' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function rainAmt(v) { return '<span class="rt rt-' + rainTier(v) + '">' + inch(v) + '</span>'; }
  // Past vs next 24 h: 'up2' when ≥ +1 in and at least double, 'up' when ≥ +0.5 in and double; 'dn' when a wet day
  // (≥ 0.5 in) is followed by under a third of it; else ''.
  function rainJump(past, next) {
    if (past == null || next == null) return '';
    var d = next - past;
    if (d >= 1 && next >= 2 * past) return 'up2';
    if (d >= 0.5 && next >= 2 * past) return 'up';
    if (past >= 0.5 && next <= past / 3) return 'dn';
    return '';
  }

  return {
    pressureUrl: pressureUrl, parsePressure: parsePressure, pressureFalls: pressureFalls, loadPressure: loadPressure, pressurePts: pressurePts,
    RAIN_TIERS: RAIN_TIERS, rainTier: rainTier, rainAmt: rainAmt, rainJump: rainJump, inch: inch,
    pageData: pageData, groupValue: groupValue, medianWindow: medianWindow, wasIssue: wasIssue,
    BASE: BASE, BASINS: BASINS, CODES: CODES, WET: WET, DRY_GAP: DRY_GAP, ACFT_PER_IN_SQMI: ACFT_PER_IN_SQMI,
    url: url, archiveUrl: archiveUrl, parse: parse, summarize: summarize, sumBetween: sumBetween, basinOutlook: basinOutlook, localArea: localArea, condition: condition, windLevel: windLevel, compass: compass,
    snotelUrl: snotelUrl, parseSnotel: parseSnotel, accumDiff: accumDiff, stationsFor: stationsFor, pstMs: pstMs,
    load: load, loadSnotel: loadSnotel, loadRange: loadRange, loadPoints: loadPoints, fcDaysFor: fcDaysFor, pageUrl: pageUrl, nwsUrl: nwsUrl,
    _clear: function () { cache = null; snoCache = null; }
  };
});

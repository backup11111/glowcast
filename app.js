(function () {
  'use strict';

  const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
  const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  // 如申请了 Open-Meteo 免费 API Key（open-meteo.com 注册），填入这里可大幅提升限额、脱离家庭 IP 共享限制
  const OPENMETEO_APIKEY = '';
  const MODELS = [
    { suffix: 'ecmwf_ifs025', label: 'EC', cls: 'ec' },
    { suffix: 'gfs_global', label: 'GFS', cls: 'gfs' },
    { suffix: 'icon_global', label: 'ICON', cls: 'icon' },
    { suffix: 'gem_global', label: 'GEM', cls: 'gem' },
  ];
  // 全国城市数据来自 cities.js（按省分组），扁平化为查询列表
  const CITIES = [];
  const CITY_GROUPS = window.GLOW_CITIES || [];
  for (const g of CITY_GROUPS) {
    for (const c of g.c) CITIES.push({ name: c[0], lat: c[1], lon: c[2], province: g.p });
  }

  // 国内地图瓦片（GCJ-02 坐标系，加载快且稳定）
  const AMAP_STREET = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
  const AMAP_SAT = 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}';
  const TENCENT_STREET = 'https://rt{s}.map.gtimg.com/tile?z={z}&x={x}&y={y}&styleid=3&scene=0&version=347';

  const citySel = document.getElementById('citySelect');
  const cardsEl = document.getElementById('cards');
  const statusEl = document.getElementById('status');
  const locateBtn = document.getElementById('locateBtn');
  const pickBtn = document.getElementById('pickBtn');
  const refreshBtn = document.getElementById('refreshBtn');
  const mapModal = document.getElementById('mapModal');
  const mapModalClose = document.getElementById('mapModalClose');
  const pickerMapEl = document.getElementById('pickerMap');
  const citySearch = document.getElementById('citySearch');

  let current = { lat: 39.9042, lon: 116.4074, name: '北京' };
  const maps = {};
  let pickerMap = null;
  let pickerMarker = null;
  let lastLoadDay = '';
  let midnightTimer = null;

  const pad = n => String(n).padStart(2, '0');
  const sleepMs = ms => new Promise(r => setTimeout(r, ms));
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const fmtDate = dstr => {
    const d = new Date(dstr + 'T00:00');
    return `${WEEK[d.getDay()]} ${d.getMonth() + 1}月${d.getDate()}日`;
  };

  function weatherEmoji(code) {
    if (code === 0) return '☀️';
    if (code === 1) return '🌤️';
    if (code === 2) return '⛅';
    if (code === 3) return '☁️';
    if (code === 45 || code === 48) return '🌫️';
    if (code >= 51 && code <= 67) return '🌧️';
    if (code >= 71 && code <= 77) return '🌨️';
    if (code >= 80 && code <= 82) return '🌦️';
    if (code >= 85 && code <= 86) return '🌨️';
    if (code >= 95) return '⛈️';
    return '🌡️';
  }

  function scoreColor(score) {
    // 质量色阶：紫色系，越高越深
    if (score >= 78) return '#7C3AED';
    if (score >= 60) return '#8B5CF6';
    if (score >= 40) return '#A78BFA';
    if (score >= 22) return '#C4B5FD';
    return '#DDD6FE';
  }

  function qualityColor(score) {
    // 质量越高紫色越深，越低越浅直至透明；非线性曲线放大对比
    const t = Math.max(0, Math.min(1, score / 100));
    const k = Math.pow(t, 1.6);
    const alpha = 0.04 + 0.88 * k;
    const mix = (a, b) => Math.round(a + (b - a) * k);
    return `rgba(${mix(237, 109)}, ${mix(233, 40)}, ${mix(254, 217)}, ${alpha.toFixed(3)})`;
  }

  function probColor(score) {
    // 概率越高橙色越深，越低越浅直至透明；非线性曲线放大对比
    const t = Math.max(0, Math.min(1, score / 100));
    const k = Math.pow(t, 1.6);
    const alpha = 0.04 + 0.88 * k;
    const mix = (a, b) => Math.round(a + (b - a) * k);
    // 深橙 #C2410C → 浅橙 #FFE9CC
    return `rgba(${mix(255, 194)}, ${mix(233, 65)}, ${mix(204, 12)}, ${alpha.toFixed(3)})`;
  }

  function destPoint(lat, lon, km, bearingDeg) {
    const R = 6371;
    const d = km / R;
    const br = (bearingDeg * Math.PI) / 180;
    const la = (lat * Math.PI) / 180;
    const lo = (lon * Math.PI) / 180;
    const lat2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(br));
    const lon2 = lo + Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat2));
    return [(lat2 * 180) / Math.PI, (lon2 * 180) / Math.PI];
  }

  async function fetchWithRetry(url, attempts, delayMs, onRetry) {
    let lastErr = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        const res = await fetch(url);
        if (res.ok) return res;
        lastErr = new Error('HTTP ' + res.status);
      } catch (e) { lastErr = e; }
      if (i < attempts) {
        if (onRetry) onRetry(i + 1, attempts);
        // 429 限流时延长等待，给服务端恢复时间
        const wait = lastErr && /429/.test(lastErr.message) ? 4000 : delayMs;
        await sleepMs(wait * i);
      }
    }
    throw lastErr || new Error('fetch failed');
  }

  async function fetchAll(lat, lon, onRetry) {
    const fcUrl = `${FORECAST_URL}?latitude=${lat}&longitude=${lon}`
      + `&models=${MODELS.map(m => m.suffix).join(',')}`
      + '&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,precipitation,precipitation_probability,weather_code'
      + '&daily=sunrise,sunset,weather_code&forecast_days=3&timezone=auto'
      + (OPENMETEO_APIKEY ? `&apikey=${OPENMETEO_APIKEY}` : '');
    const aqUrl = `${AIR_URL}?latitude=${lat}&longitude=${lon}&hourly=aerosol_optical_depth,pm2_5&forecast_days=3&timezone=auto`
      + (OPENMETEO_APIKEY ? `&apikey=${OPENMETEO_APIKEY}` : '');
    const fcRes = await fetchWithRetry(fcUrl, 3, 1500, onRetry);
    const fc = await fcRes.json();
    let aq = null;
    try {
      const aqRes = await fetchWithRetry(aqUrl, 2, 1500);
      aq = await aqRes.json();
    } catch (e) { aq = null; /* AOD 缺失时继续 */ }
    return { fc, aq };
  }

  function aodAt(aq, prefix) {
    if (!aq || !aq.hourly) return null;
    const i = aq.hourly.time.indexOf(prefix);
    return i >= 0 ? aq.hourly.aerosol_optical_depth[i] : null;
  }

  function mergeEvt(modelEvents, aod) {
    // modelEvents: [{suffix, ev}]，聚合各模式评分并计算一致性
    const valid = modelEvents.filter(x => x.ev);
    if (!valid.length) return null;
    const base = valid[0].ev;
    const scores = {};
    for (const { suffix, ev } of valid) scores[suffix] = GlowScoring.applyAerosol(ev.score, aod);
    const vals = Object.values(scores);
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    const spread = Math.max(...vals) - Math.min(...vals);
    const consensus = spread <= 8
      ? { text: '多模式一致', tone: 'good' }
      : spread <= 20
        ? { text: '模式略有分歧', tone: '' }
        : { text: '模式分歧较大', tone: 'warn' };
    const chips = (base.chips || []).slice();
    const ai = GlowScoring.aerosolInfo(aod);
    if (ai.label) chips.push({ text: `${ai.label} · AOD ${aod.toFixed(2)}`, tone: ai.tone });
    chips.push(consensus);
    return {
      avg, scores, chips, passed: base.passed,
      low: base.low, mid: base.mid, high: base.high, hour: base.hour,
    };
  }

  function computeRainbow(fc, dayIndex, lat, lon) {
    const daily = fc.daily;
    const day = daily.time[dayIndex];
    const sr = daily.sunrise_ecmwf_ifs025 && daily.sunrise_ecmwf_ifs025[dayIndex];
    const ss = daily.sunset_ecmwf_ifs025 && daily.sunset_ecmwf_ifs025[dayIndex];
    if (!sr || !ss) return null;
    const srH = +sr.slice(11, 13);
    const ssH = +ss.slice(11, 13);
    const times = fc.hourly.time;
    let best = null;
    for (let h = srH + 1; h <= ssH; h++) {
      const prefix = `${day}T${pad(h)}:00`;
      const i = times.indexOf(prefix);
      if (i < 0) continue;
      const pp = Math.max(
        fc.hourly.precipitation_probability_ecmwf_ifs025[i] ?? 0,
        fc.hourly.precipitation_probability_gfs_global[i] ?? 0
      );
      const cc = fc.hourly.cloud_cover_ecmwf_ifs025[i];
      const pos = SunCalc.getPosition(new Date(prefix), lat, lon);
      const el = (pos.altitude * 180) / Math.PI;
      const prob = GlowScoring.rainbowChance(pp, cc, el);
      if (!best || prob > best.prob) best = { prob, hour: h };
    }
    if (best && best.prob >= 30) {
      best.time = `${pad(best.hour)}:00`;
      const mid = srH + (ssH - srH) / 2;
      best.dir = best.hour < mid ? '西' : '东';
      return best;
    }
    return null;
  }

  function buildDays(fc, aq, lat, lon) {
    const perModel = MODELS.map(m => ({
      m,
      events: GlowScoring.computeDayEvents({
        hourly: GlowScoring.extractModel(fc.hourly, m.suffix),
        daily: GlowScoring.extractDailyModel(fc.daily, m.suffix),
      }),
    }));
    const days = [];
    const n = fc.daily.time.length;
    for (let d = 0; d < n; d++) {
      const ec = perModel[0].events[d];
      const gfs = perModel[1].events[d];
      const day = ec.day;
      const aodM = aodAt(aq, `${day}T${pad(+ec.sunrise.slice(0, 2))}:00`);
      const aodE = aodAt(aq, `${day}T${pad(+ec.sunset.slice(0, 2))}:00`);
      days.push({
        day,
        sunrise: ec.sunrise,
        sunset: ec.sunset,
        code: ec.code,
        morning: mergeEvt(perModel.map(pm => ({ suffix: pm.m.suffix, ev: pm.events[d].morning })), aodM),
        evening: mergeEvt(perModel.map(pm => ({ suffix: pm.m.suffix, ev: pm.events[d].evening })), aodE),
        rainbow: computeRainbow(fc, d, lat, lon),
      });
    }
    return days;
  }

  function cloudProfile(ev) {
    const row = (label, v, cls) => `
      <div class="cp-row"><span class="cp-label">${label}</span>
      <div class="cp-bar ${cls}"><i style="width:${Math.min(100, v)}%"></i></div><b>${v}%</b></div>`;
    return `<div class="cloudprofile">
      ${row('高云 &gt;6km', ev.high, 'high')}
      ${row('中云 2–6km', ev.mid, 'mid')}
      ${row('低云 &lt;2km', ev.low, 'low')}
    </div>`;
  }

  // 卡片地图：懒加载初始化（进入视口才建图），基础底图 + 事件装饰
  function ensureCardMap(card, di, day) {
    const mapEl = card.querySelector('.map');
    const initMap = () => {
      if (mapEl.dataset.init === '1') return;
      mapEl.dataset.init = '1';
      const cfg = JSON.parse(mapEl.dataset.cfg);
      const gcj = GlowScoring.wgs84ToGcj02(cfg.lat, cfg.lon);
      const map = L.map(mapEl, { zoomControl: true }).setView(gcj, 8);
      const amap = L.tileLayer(AMAP_STREET, { subdomains: ['1', '2', '3', '4'], attribution: '© 高德地图', maxZoom: 18 });
      const amapSat = L.tileLayer(AMAP_SAT, { subdomains: ['1', '2', '3', '4'], attribution: '© 高德地图', maxZoom: 18 });
      const tencent = L.tileLayer(TENCENT_STREET, { subdomains: ['0', '1', '2', '3'], attribution: '© 腾讯地图', maxZoom: 18 });
      amap.addTo(map);
      map._glowBases = { 高德街道: amap, 高德卫星: amapSat, 腾讯街道: tencent };
      const entry = {
        map, cfg, day, ev: 'morning',
        morning: null, evening: null,
        overlayControl: null, fitted: false,
        deco: L.layerGroup().addTo(map),
      };
      maps['d' + di] = entry;
      applyEvent(entry);
      setTimeout(() => map.invalidateSize(), 60);
    };
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver(es => {
        if (es.some(e => e.isIntersecting)) { initMap(); io.disconnect(); }
      }, { rootMargin: '200px' });
      io.observe(card);
    } else {
      initMap();
    }
  }

  // 按当前事件渲染标记/范围圈/太阳方向/渐变字段
  function applyEvent(entry) {
    const { map, cfg, day, deco } = entry;
    deco.clearLayers();
    const gcj = GlowScoring.wgs84ToGcj02(cfg.lat, cfg.lon);
    L.marker(gcj).addTo(deco);
    const ev = day[entry.ev];
    if (ev) {
      L.circle(gcj, {
        radius: 50000, color: scoreColor(ev.avg), weight: 2,
        fillColor: scoreColor(ev.avg), fillOpacity: 0.12,
      }).addTo(deco);
      const instant = `${day.day}T${pad(ev.hour)}:00`;
      const pos = SunCalc.getPosition(new Date(instant), cfg.lat, cfg.lon);
      const bearing = (((pos.azimuth * 180) / Math.PI + 180) % 360 + 360) % 360;
      const dest = destPoint(gcj[0], gcj[1], 45, bearing);
      L.polyline([gcj, dest], { color: '#ffd24d', weight: 2, dashArray: '6 6' }).addTo(deco);
    }
    // 重建图层控件（底图 + 当前事件的概率/质量字段）
    if (entry.prevFields) {
      try { entry.prevFields.prob.remove(); entry.prevFields.qual.remove(); } catch (e) { /* 忽略 */ }
      entry.prevFields = null;
    }
    if (entry.overlayControl) { entry.overlayControl.remove(); entry.overlayControl = null; }
    const fields = entry[entry.ev];
    if (fields) {
      entry.prevFields = fields;
      entry.overlayControl = L.control.layers(map._glowBases, {
        概率分布图: fields.prob,
        质量分布图: fields.qual,
      }, { position: 'topright' }).addTo(map);
      fields.prob.addTo(map);
      if (!entry.fitted) {
        entry.fitted = true;
        try {
          const bounds = L.latLngBounds(fields.prob._points.map(p => [p.lat, p.lon]));
          map.fitBounds(bounds.pad(0.12), { padding: [18, 18], maxZoom: 11 });
        } catch (e) { /* 忽略缩放异常 */ }
      }
    } else if (gridData && gridData.length) {
      // 全国网格已就绪（先于地图初始化完成），补挂渐变字段
      addOverlays(entry);
    }
  }

  // 朝霞/晚霞分段切换（事件委托）
  cardsEl.addEventListener('click', e => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const seg = btn.closest('.event-seg');
    const card = btn.closest('.card');
    if (!seg || !card) return;
    seg.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('active', b === btn));
    const ev = btn.dataset.ev;
    const di = card.dataset.di;
    const entry = maps['d' + di];
    if (entry && entry.ev !== ev) {
      entry.ev = ev;
      applyEvent(entry);
    }
    const det = document.getElementById('detail-' + di);
    if (det && card._details) det.innerHTML = card._details[ev];
  });

  // ---------- 全国网格概率图：固定全国范围，单次批量请求，按天缓存 ----------
  let gridData = null;
  let gridToken = 0;
  const gridCache = {}; // 全国网格缓存：每天一次，切换城市/选点秒出
  const GRID_LAT_MIN = 18;
  const GRID_LAT_MAX = 53;
  const GRID_LON_MIN = 73;
  const GRID_LON_MAX = 135;
  const GRID_STEP = 2;
  let gridPointCount = 0;
  let gridCols = 0;

  async function loadGrid() {
    const token = ++gridToken;
    const lats = [];
    const lons = [];
    const pts = [];
    for (let la = GRID_LAT_MIN; la <= GRID_LAT_MAX; la += GRID_STEP) {
      for (let lo = GRID_LON_MIN; lo <= GRID_LON_MAX; lo += GRID_STEP) {
        lats.push(la);
        lons.push(lo);
        pts.push({ lat: la, lon: lo });
      }
    }
    const lonCount = (GRID_LON_MAX - GRID_LON_MIN) / GRID_STEP + 1;
    gridCols = lonCount;
    gridPointCount = pts.length;
    // 按天缓存：跨天自动失效，避免零点后用到旧数据
    const cacheKey = 'national-' + new Date().toDateString();
    const cached = gridCache[cacheKey];
    if (cached) {
      gridData = cached.data;
      for (const id of Object.keys(maps)) addOverlays(maps[id]);
      return;
    }
    const url = `${FORECAST_URL}?latitude=${lats.join(',')}&longitude=${lons.join(',')}`
      + '&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,precipitation_probability,weather_code'
      + '&daily=sunrise,sunset,weather_code&forecast_days=3&timezone=auto'
      + (OPENMETEO_APIKEY ? `&apikey=${OPENMETEO_APIKEY}` : '');
    let results = null;
    for (let attempt = 0; attempt < 2 && !results; attempt++) {
      if (attempt) await sleepMs(2500);
      if (token !== gridToken) return;
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error('grid ' + res.status);
        results = await res.json();
      } catch (e) { results = null; }
    }
    if (token !== gridToken) return; // 已触发新加载，丢弃过期结果
    if (!Array.isArray(results) || !results.length) {
      for (const id of Object.keys(maps)) {
        const st = document.getElementById('grid-status-' + maps[id].cfg.mapId);
        if (st) st.textContent = '概率图暂不可用，请点 🔄 重试';
      }
      return;
    }
    gridData = [];
    results.forEach((fc, k) => {
      if (!fc || !fc.hourly || !fc.daily) return;
      gridData.push({
        lat: pts[k].lat,
        lon: pts[k].lon,
        events: GlowScoring.computeDayEvents({ hourly: fc.hourly, daily: fc.daily }),
      });
    });
    gridCache[cacheKey] = { data: gridData };
    for (const id of Object.keys(maps)) {
      if (maps[id]) addOverlays(maps[id]);
    }
  }

  // 连续渐变颜色面图层（按图层坐标绘制：拖动/缩放与底图严格同步，零延迟）
  class GlowFieldLayer extends L.Layer {
    constructor(points, colorFn, cols) {
      super();
      this._points = points; // [{lat, lon, v}] 按行排列（纬度递增）
      this._colorFn = colorFn; // v(0-100) -> rgba
      this._cols = cols || Math.round(Math.sqrt(points.length));
      this._frame = null;
    }
    onAdd(map) {
      this._map = map;
      this._canvas = L.DomUtil.create('canvas', 'glow-field-canvas');
      this._canvas.style.position = 'absolute';
      this._canvas.style.pointerEvents = 'none';
      this._canvas.style.zIndex = '500';
      map.getPanes().overlayPane.appendChild(this._canvas);
      map.on('moveend zoomend resize', this._schedule, this);
      this._schedule();
    }
    onRemove(map) {
      if (this._frame) cancelAnimationFrame(this._frame);
      this._frame = null;
      L.DomUtil.remove(this._canvas);
      this._canvas = null;
      map.off('moveend zoomend resize', this._schedule, this);
    }
    _schedule() {
      if (this._frame) return;
      this._frame = requestAnimationFrame(() => {
        this._frame = null;
        this._redraw();
      });
    }
    _redraw() {
      if (!this._canvas || !this._map) return;
      const ctx = this._canvas.getContext('2d');
      if (!ctx) return;
      const map = this._map;
      const N = this._cols;
      const R = Math.round(this._points.length / N);
      const pts = [];
      for (const p of this._points) {
        if (p.v == null) continue;
        // 图层坐标：与地图容器同步平移/缩放
        const px = map.latLngToLayerPoint([p.lat, p.lon]);
        pts.push({ x: px.x, y: px.y, v: p.v });
      }
      if (pts.length !== N * R || N < 2 || R < 2) return;
      pts.sort((a, b) => a.y - b.y || a.x - b.x);
      const rows = [];
      for (let i = 0; i < R; i++) rows.push(pts.slice(i * N, (i + 1) * N).sort((a, b) => a.x - b.x));
      const minX = rows[0][0].x;
      const maxX = rows[0][N - 1].x;
      const minY = rows[0][0].y;
      const maxY = rows[R - 1][0].y;
      const spanX = Math.max(1, maxX - minX);
      const spanY = Math.max(1, maxY - minY);
      // 低分辨率渲染 + 浏览器平滑放大，获得连续渐变（分辨率上限保证拖动后重绘速度）
      const MAXPIX = 480;
      const step = Math.max(1, Math.ceil(Math.max(spanX, spanY) / MAXPIX));
      const offW = Math.max(2, Math.round(spanX / step));
      const offH = Math.max(2, Math.round(spanY / step));
      const off = document.createElement('canvas');
      off.width = offW;
      off.height = offH;
      const octx = off.getContext('2d');
      if (!octx) return;
      const img = octx.createImageData(offW, offH);
      const data = img.data;
      const parse = c => {
        const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (!m) return [0, 0, 0, 0];
        return [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]];
      };
      const col = [];
      for (let i = 0; i < R; i++) {
        for (let j = 0; j < N; j++) col.push(parse(this._colorFn(rows[i][j].v)));
      }
      for (let i = 0; i < R - 1; i++) {
        for (let j = 0; j < N - 1; j++) {
          const c00 = col[i * N + j];
          const c10 = col[i * N + j + 1];
          const c01 = col[(i + 1) * N + j];
          const c11 = col[(i + 1) * N + j + 1];
          const x0 = Math.round((rows[i][j].x - minX) / step);
          const x1 = Math.round((rows[i][j + 1].x - minX) / step);
          const y0 = Math.round((rows[i][j].y - minY) / step);
          const y1 = Math.round((rows[i + 1][j].y - minY) / step);
          for (let yy = y0; yy <= y1; yy++) {
            const ty = y1 > y0 ? (yy - y0) / (y1 - y0) : 0;
            for (let xx = x0; xx <= x1; xx++) {
              const tx = x1 > x0 ? (xx - x0) / (x1 - x0) : 0;
              const w00 = (1 - tx) * (1 - ty);
              const w10 = tx * (1 - ty);
              const w01 = (1 - tx) * ty;
              const w11 = tx * ty;
              const idx = (yy * offW + xx) * 4;
              data[idx] = c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11;
              data[idx + 1] = c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11;
              data[idx + 2] = c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11;
              data[idx + 3] = (c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11) * 255;
            }
          }
        }
      }
      octx.putImageData(img, 0, 0);
      // 主画布只覆盖网格区域，放在 overlayPane 的图层坐标位置，随地图容器同步移动
      this._canvas.width = spanX;
      this._canvas.height = spanY;
      this._canvas.style.width = spanX + 'px';
      this._canvas.style.height = spanY + 'px';
      L.DomUtil.setPosition(this._canvas, L.point(minX, minY));
      ctx.clearRect(0, 0, spanX, spanY);
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(off, 0, 0, offW, offH, 0, 0, spanX, spanY);
    }
  }

  // 为卡片生成朝霞/晚霞两对渐变字段（grid 数据就绪后调用，幂等）
  function addOverlays(entry) {
    if (!gridData || !gridData.length) return;
    for (const ev of ['morning', 'evening']) {
      if (entry[ev]) continue;
      const dayEvents = gridData.map(g => (g.events[entry.cfg.gridDay] || {})[ev]);
      const fieldPts = [];
      dayEvents.forEach((e, k) => {
        if (!e) return;
        const gcj = GlowScoring.wgs84ToGcj02(gridData[k].lat, gridData[k].lon);
        fieldPts.push({ lat: gcj[0], lon: gcj[1], v: e.score });
      });
      if (fieldPts.length) {
        entry[ev] = {
          prob: new GlowFieldLayer(fieldPts, probColor, gridCols),
          qual: new GlowFieldLayer(fieldPts, qualityColor, gridCols),
        };
      }
    }
    applyEvent(entry);
    const st = document.getElementById('grid-status-' + entry.cfg.mapId);
    if (st) st.textContent = gridData.length >= gridPointCount
      ? `全国概率图就绪（${gridData.length} 格点 · 覆盖全国）`
      : `概率图就绪（${gridData.length}/${gridPointCount} 点，部分区域数据缺失）`;
  }

  function render(fc, aq) {
    const days = buildDays(fc, aq, current.lat, current.lon);
    cardsEl.innerHTML = '';
    days.forEach((day, di) => {
      const card = document.createElement('div');
      card.className = 'card';
      card.dataset.di = di;
      const rainbowHtml = day.rainbow
        ? `<span class="rainbow-chip">彩虹概率 ${day.rainbow.prob}%（${day.rainbow.time} 朝${day.rainbow.dir}看）</span>`
        : '';
      const cfg = JSON.stringify({ lat: current.lat, lon: current.lon, gridDay: di, mapId: `${di}` });
      card.innerHTML = `
        <div class="card-head"><span>${fmtDate(day.day)} ${weatherEmoji(day.code)} ${rainbowHtml}</span><span class="city-tag">${current.name}</span></div>
        <div class="seg event-seg">
          <button type="button" class="seg-btn active" data-ev="morning">朝霞</button>
          <button type="button" class="seg-btn" data-ev="evening">晚霞</button>
        </div>
        <div class="map" id="map-${di}" data-cfg='${cfg}'></div>
        <div class="glow-legend"><span>概率</span><i class="lg-bar"></i><span>质量</span><i class="lg-bar lg-bar-purple"></i><span id="grid-status-${di}">全国概率图计算中…</span></div>
        <div class="event-detail" id="detail-${di}"></div>
      `;
      card._details = {
        morning: detailHtml(day, day.morning, '朝霞', `日出 ${day.sunrise}`),
        evening: detailHtml(day, day.evening, '晚霞', `日落 ${day.sunset}`),
      };
      card.querySelector('.event-detail').innerHTML = card._details.morning;
      cardsEl.appendChild(card);
      ensureCardMap(card, di, day);
    });
  }

  // 文字详情（地图下方）
  function detailHtml(day, ev, name, timeLabel) {
    if (!ev) {
      return `<div class="event passed"><div class="event-top"><span class="event-name">${name}</span><span class="event-time">数据不足</span></div></div>`;
    }
    const r = GlowScoring.rating(ev.avg);
    const chips = ev.chips.map(c => `<span class="chip ${c.tone}">${c.text}</span>`).join('');
    const modelsHtml = MODELS.map(m => {
      const v = ev.scores ? ev.scores[m.suffix] : null;
      return `<span>${m.label}<b>${v == null ? '—' : v}</b></span>`;
    }).join('');
    const passedCls = ev.passed ? ' passed' : '';
    const passedTag = ev.passed ? '<span class="passed-tag">已结束</span>' : '';
    return `
      <div class="event${passedCls}">
        <div class="event-top">
          <span class="event-name">${name}</span>
          <span class="event-time">${timeLabel} · 前后1小时最佳</span>
          <span class="spacer"></span>
          ${passedTag}
          <span class="models">${modelsHtml}</span>
          <span class="badge b${r.level}">${r.label}</span>
          <span class="score">${ev.avg}</span>
        </div>
        <div class="bar"><i style="width:${Math.max(ev.avg, 2)}%"></i></div>
        ${cloudProfile(ev)}
        <div class="chips">${chips}</div>
      </div>`;
  }

  function ensurePicker() {
    if (pickerMap) return pickerMap;
    const gcj = GlowScoring.wgs84ToGcj02(current.lat, current.lon);
    const map = L.map(pickerMapEl, { zoomControl: true }).setView(gcj, 10);
    L.tileLayer(AMAP_STREET, { subdomains: ['1', '2', '3', '4'], attribution: '© 高德地图', maxZoom: 18 }).addTo(map);
    pickerMarker = L.marker(gcj).addTo(map);
    map.on('click', e => {
      // 地图上是 GCJ-02，转回 WGS-84 再请求天气数据
      const wgs = GlowScoring.gcj02ToWgs84(e.latlng.lat, e.latlng.lng);
      pickerMarker.setLatLng(e.latlng);
      setLocation(+wgs[0].toFixed(4), +wgs[1].toFixed(4), '已选位置');
      closePicker();
    });
    pickerMap = map;
    pickerMapEl._glowMap = map; // 供自动化测试访问
    return map;
  }

  function openPicker() {
    mapModal.classList.remove('hidden');
    const m = ensurePicker();
    const gcj = GlowScoring.wgs84ToGcj02(current.lat, current.lon);
    m.setView(gcj, Math.max(m.getZoom(), 8));
    if (pickerMarker) pickerMarker.setLatLng(gcj);
    setTimeout(() => m.invalidateSize(), 60);
  }

  function closePicker() {
    mapModal.classList.add('hidden');
  }

  function setLocation(lat, lon, name) {
    current = { lat, lon, name: locationLabel(lat, lon, name) };
    citySel.value = '';
    saveLocation();
    loadForecast();
  }

  // 选点/定位后的名称解析：反查最近城市，让用户知道选的是哪里
  function locationLabel(lat, lon, baseName) {
    if (baseName === '已选位置' || baseName === '当前位置') {
      const nc = GlowScoring.nearestCity(lat, lon, CITIES);
      if (nc) {
        return nc.dist <= 60
          ? `${baseName} · ${nc.name}附近`
          : `${baseName} · 距${nc.name}约${Math.round(nc.dist)}km`;
      }
    }
    return baseName;
  }

  function parseIpJson(j) {
    let lat = null;
    let lon = null;
    if (j.latitude != null && j.longitude != null) { lat = +j.latitude; lon = +j.longitude; }
    else if (j.lat != null && j.lon != null) { lat = +j.lat; lon = +j.lon; }
    else if (typeof j.loc === 'string' && j.loc.includes(',')) {
      const parts = j.loc.split(',');
      lat = +parts[0];
      lon = +parts[1];
    }
    if (!isFinite(lat) || !isFinite(lon)) return null;
    return { lat, lon, name: j.city || j.region || j.province || '当前位置' };
  }

  async function locateByIp() {
    const sources = [
      'https://ipwho.is/',
      'https://api.ip.sb/geoip',
      'https://ipinfo.io/json',
      'https://ipapi.co/json/',
    ];
    for (const u of sources) {
      try {
        const r = await fetch(u, { headers: { 'User-Agent': 'GlowCast/2.1' } });
        if (!r.ok) continue;
        const j = await r.json();
        if (j && j.success === false) continue;
        const loc = parseIpJson(j);
        if (loc) return loc;
      } catch (e) { /* 尝试下一个 */ }
    }
    return null;
  }

  async function locate() {
    statusEl.textContent = '定位中…';
    if (navigator.geolocation) {
      try {
        const pos = await new Promise((res, rej) =>
          navigator.geolocation.getCurrentPosition(res, rej, { timeout: 8000, maximumAge: 300000 })
        );
        setLocation(+pos.coords.latitude.toFixed(4), +pos.coords.longitude.toFixed(4), '当前位置');
        return;
      } catch (e) { /* 继续尝试 IP 定位 */ }
    }
    statusEl.textContent = 'GPS 定位不可用，尝试 IP 定位…';
    const ip = await locateByIp();
    if (ip) setLocation(ip.lat, ip.lon, ip.name);
    else statusEl.textContent = '自动定位失败：请选择城市或点 🗺️ 选点';
  }

  function buildCityOptions() {
    for (const g of CITY_GROUPS) {
      const og = document.createElement('optgroup');
      og.label = g.p;
      for (const c of g.c) {
        const o = document.createElement('option');
        o.value = c[0];
        o.textContent = c[0];
        og.appendChild(o);
      }
      citySel.appendChild(og);
    }
  }

  function filterCities(q) {
    q = (q || '').trim();
    for (const o of citySel.options) {
      o.hidden = !(!q || o.textContent.includes(q));
    }
    for (const g of citySel.querySelectorAll('optgroup')) {
      const any = Array.from(g.querySelectorAll('option')).some(o => !o.hidden);
      g.hidden = !any;
    }
  }

  function saveLocation() {
    try { localStorage.setItem('glowcast:loc', JSON.stringify(current)); } catch (e) { /* 忽略 */ }
  }

  function restoreLocation() {
    try {
      const raw = localStorage.getItem('glowcast:loc');
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved && typeof saved.lat === 'number' && typeof saved.lon === 'number') {
        current = saved;
        if (saved.name && CITIES.some(c => c.name === saved.name)) citySel.value = saved.name;
      }
    } catch (e) { /* 忽略 */ }
  }

  // 跨天自动刷新：次日 00:02 重新拉取未来三天
  function scheduleMidnightRefresh() {
    if (midnightTimer) clearTimeout(midnightTimer);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 2, 0);
    midnightTimer = setTimeout(() => {
      loadForecast();
      scheduleMidnightRefresh();
    }, Math.max(1000, next.getTime() - now.getTime()));
  }

  // 页面从后台回到前台时，若日期已变化则刷新（覆盖手机休眠导致定时器延迟的情况）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && lastLoadDay && new Date().toDateString() !== lastLoadDay) {
      loadForecast();
    }
  });

  function resetMapsAndGrid() {
    // 定位变化时清空旧地图实例与旧网格数据，确保概率/质量图跟随新位置
    gridData = null;
    for (const id of Object.keys(maps)) {
      const entry = maps[id];
      try { entry.map.remove(); } catch (e) { /* 忽略 */ }
      delete maps[id];
    }
  }

  async function loadForecast() {
    statusEl.textContent = `正在加载 ${current.name} 的预报…（EC/GFS/ICON/GEM 四模式交叉验证）`;
    resetMapsAndGrid();
    loadGrid(); // 全国网格与中心数据并行加载
    try {
      const { fc, aq } = await fetchAll(current.lat, current.lon, (n, max) => {
        statusEl.textContent = `网络异常，自动重试中（第 ${n}/${max} 次）…`;
      });
      render(fc, aq);
      lastLoadDay = new Date().toDateString();
      const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      statusEl.textContent = `已更新 ${now} · ${current.name} · 四模式交叉验证`;
    } catch (e) {
      cardsEl.innerHTML = '';
      if (/429/.test(String(e && e.message))) {
        statusEl.textContent = '数据源限流中（每小时整点自动恢复），请稍后再试或切换到移动数据';
      } else {
        statusEl.textContent = '加载失败：请检查网络后点 🔄 重试';
      }
    }
  }

  function loadPublicUrl() {
    // 从看护脚本维护的文件读取当前公网地址并展示
    fetch('current-public-url.txt', { cache: 'no-store' })
      .then(r => (r.ok ? r.text() : ''))
      .then(t => {
        const u = (t || '').trim();
        if (/^https?:\/\//.test(u)) {
          const link = document.getElementById('pubUrlLink');
          if (link) {
            link.href = u;
            link.textContent = u;
          }
          const wrap = document.getElementById('pubUrlWrap');
          if (wrap) wrap.classList.remove('hidden');
        }
      })
      .catch(() => { /* 无公网入口文件时保持隐藏 */ });
  }

  // PWA：注册 Service Worker（仅 HTTPS/本地环境）+ 安装引导
  function setupInstall() {
    if ('serviceWorker' in navigator
      && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('sw.js').catch(() => { /* 忽略 */ });
    }
    const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || window.navigator.standalone === true;
    if (isStandalone) return;
    let dismissed = false;
    try { dismissed = !!localStorage.getItem('glowcast:install-hint'); } catch (e) { /* 忽略 */ }
    const hint = document.getElementById('installHint');
    if (!hint || dismissed) return;
    hint.classList.remove('hidden');
    document.getElementById('installHintClose').addEventListener('click', () => {
      hint.classList.add('hidden');
      try { localStorage.setItem('glowcast:install-hint', '1'); } catch (e) { /* 忽略 */ }
    });
    const installBtn = document.getElementById('installBtn');
    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', ev => {
      ev.preventDefault();
      deferredPrompt = ev;
      installBtn.classList.remove('hidden');
    });
    installBtn.addEventListener('click', async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
        deferredPrompt = null;
        hint.classList.add('hidden');
        try { localStorage.setItem('glowcast:install-hint', '1'); } catch (e) { /* 忽略 */ }
      } else {
        installBtn.textContent = 'iOS：分享 → 添加到主屏幕';
        installBtn.disabled = true;
      }
    });
  }

  function init() {
    if (window.L && L.Icon && L.Icon.Default) L.Icon.Default.imagePath = 'vendor/leaflet/images/';
    buildCityOptions();
    restoreLocation();
    citySel.addEventListener('change', () => {
      const c = CITIES.find(x => x.name === citySel.value);
      if (c) {
        current = { lat: c.lat, lon: c.lon, name: c.name };
        saveLocation();
        loadForecast();
      }
    });
    locateBtn.addEventListener('click', locate);
    pickBtn.addEventListener('click', openPicker);
    mapModalClose.addEventListener('click', closePicker);
    refreshBtn.addEventListener('click', loadForecast);
    if (citySearch) {
      citySearch.addEventListener('input', () => filterCities(citySearch.value));
      citySearch.addEventListener('change', () => {
        const vis = Array.from(citySel.options).filter(o => !o.hidden);
        if (vis.length === 1) {
          citySel.value = vis[0].value;
          const c = CITIES.find(x => x.name === vis[0].value);
          if (c) {
            current = { lat: c.lat, lon: c.lon, name: c.name };
            saveLocation();
            loadForecast();
          }
        }
      });
    }
    loadForecast();
    loadPublicUrl();
    scheduleMidnightRefresh();
    setupInstall();
  }

  init();
})();

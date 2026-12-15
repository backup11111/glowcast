(function () {
  'use strict';

  const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
  const AIR_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
  const MODELS = [
    { suffix: 'ecmwf_ifs025', label: 'EC', cls: 'ec' },
    { suffix: 'gfs_global', label: 'GFS', cls: 'gfs' },
  ];
  const CITIES = [
    { name: '北京', lat: 39.9042, lon: 116.4074 },
    { name: '上海', lat: 31.2304, lon: 121.4737 },
    { name: '广州', lat: 23.1291, lon: 113.2644 },
    { name: '深圳', lat: 22.5431, lon: 114.0579 },
    { name: '成都', lat: 30.5728, lon: 104.0668 },
    { name: '重庆', lat: 29.5630, lon: 106.5516 },
    { name: '杭州', lat: 30.2741, lon: 120.1551 },
    { name: '武汉', lat: 30.5928, lon: 114.3055 },
    { name: '西安', lat: 34.3416, lon: 108.9398 },
    { name: '南京', lat: 32.0603, lon: 118.7969 },
    { name: '天津', lat: 39.3434, lon: 117.3616 },
    { name: '苏州', lat: 31.2989, lon: 120.5853 },
    { name: '长沙', lat: 28.2282, lon: 112.9388 },
    { name: '郑州', lat: 34.7466, lon: 113.6254 },
    { name: '青岛', lat: 36.0671, lon: 120.3826 },
    { name: '昆明', lat: 25.0389, lon: 102.7183 },
    { name: '厦门', lat: 24.4798, lon: 118.0894 },
    { name: '哈尔滨', lat: 45.8038, lon: 126.5349 },
    { name: '沈阳', lat: 41.8057, lon: 123.4315 },
    { name: '大连', lat: 38.9140, lon: 121.6147 },
    { name: '乌鲁木齐', lat: 43.8256, lon: 87.6168 },
    { name: '拉萨', lat: 29.6520, lon: 91.1721 },
    { name: '三亚', lat: 18.2528, lon: 109.5119 },
    { name: '香港', lat: 22.3193, lon: 114.1694 },
    { name: '台北', lat: 25.0330, lon: 121.5654 },
  ];

  const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const ESRI_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

  const citySel = document.getElementById('citySelect');
  const cardsEl = document.getElementById('cards');
  const statusEl = document.getElementById('status');
  const locateBtn = document.getElementById('locateBtn');
  const pickBtn = document.getElementById('pickBtn');
  const refreshBtn = document.getElementById('refreshBtn');
  const mapModal = document.getElementById('mapModal');
  const mapModalClose = document.getElementById('mapModalClose');
  const pickerMapEl = document.getElementById('pickerMap');

  let current = { lat: 39.9042, lon: 116.4074, name: '北京' };
  const maps = {};
  let pickerMap = null;
  let pickerMarker = null;

  const pad = n => String(n).padStart(2, '0');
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
    if (score >= 78) return '#ff8a3d';
    if (score >= 60) return '#ffb347';
    if (score >= 40) return '#7c9bd4';
    if (score >= 22) return '#8a86b8';
    return '#5c5878';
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

  async function fetchAll(lat, lon) {
    const fcUrl = `${FORECAST_URL}?latitude=${lat}&longitude=${lon}`
      + `&models=${MODELS.map(m => m.suffix).join(',')}`
      + '&hourly=cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,precipitation,precipitation_probability,weather_code'
      + '&daily=sunrise,sunset,weather_code&forecast_days=3&timezone=auto';
    const aqUrl = `${AIR_URL}?latitude=${lat}&longitude=${lon}&hourly=aerosol_optical_depth,pm2_5&forecast_days=3&timezone=auto`;
    const [fcRes, aqRes] = await Promise.all([fetch(fcUrl), fetch(aqUrl)]);
    if (!fcRes.ok) throw new Error('天气数据请求失败 ' + fcRes.status);
    const fc = await fcRes.json();
    const aq = aqRes.ok ? await aqRes.json() : null;
    return { fc, aq };
  }

  function aodAt(aq, prefix) {
    if (!aq || !aq.hourly) return null;
    const i = aq.hourly.time.indexOf(prefix);
    return i >= 0 ? aq.hourly.aerosol_optical_depth[i] : null;
  }

  function mergeEvt(ec, gfs, aod) {
    if (!ec && !gfs) return null;
    const base = ec || gfs;
    const scoreEc = ec ? GlowScoring.applyAerosol(ec.score, aod) : null;
    const scoreGfs = gfs ? GlowScoring.applyAerosol(gfs.score, aod) : null;
    const vals = [scoreEc, scoreGfs].filter(v => v != null);
    const avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    const chips = (base.chips || []).slice();
    const ai = GlowScoring.aerosolInfo(aod);
    if (ai.label) chips.push({ text: `${ai.label} · AOD ${aod.toFixed(2)}`, tone: ai.tone });
    return {
      avg, scoreEc, scoreGfs, chips, passed: base.passed,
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
        morning: mergeEvt(ec.morning, gfs.morning, aodM),
        evening: mergeEvt(ec.evening, gfs.evening, aodE),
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

  function eventRow(day, ev, name, timeLabel, emoji, mid) {
    if (!ev) {
      return `<div class="event passed"><div class="event-top"><span class="event-name">${emoji} ${name}</span><span class="event-time">数据不足</span></div></div>`;
    }
    const r = GlowScoring.rating(ev.avg);
    const chips = ev.chips.map(c => `<span class="chip ${c.tone}">${c.text}</span>`).join('');
    const modelsHtml = MODELS.map(m => {
      const v = m.suffix === 'ecmwf_ifs025' ? ev.scoreEc : ev.scoreGfs;
      return `<span class="${m.cls}">${m.label} <b>${v == null ? '—' : v}</b></span>`;
    }).join('');
    const instant = `${day.day}T${pad(ev.hour)}:00`;
    const cfg = JSON.stringify({ lat: current.lat, lon: current.lon, score: ev.avg, instant });
    return `
      <div class="event${ev.passed ? ' passed' : ''}">
        <div class="event-top">
          <span class="event-name">${emoji} ${name}</span>
          <span class="event-time">${timeLabel} · 前后1小时最佳</span>
          <span class="spacer"></span>
          ${ev.passed ? '<span class="passed-tag">已结束</span>' : ''}
          <span class="models">${modelsHtml}</span>
          <span class="badge b${r.level}">${r.emoji} ${r.label}</span>
          <span class="score">${ev.avg}</span>
        </div>
        <div class="bar"><i style="width:${Math.max(ev.avg, 2)}%"></i></div>
        ${cloudProfile(ev)}
        <div class="chips">${chips}</div>
        <details class="map-wrap">
          <summary>🗺️ 霞光范围地图</summary>
          <div class="map" id="map-${mid}" data-cfg='${cfg}'></div>
          <div class="map-legend">⭕ 约50km可观赏范围 · 虚线 = 太阳方向（朝霞看东，晚霞看西）</div>
        </details>
      </div>`;
  }

  function render(fc, aq) {
    const days = buildDays(fc, aq, current.lat, current.lon);
    cardsEl.innerHTML = '';
    days.forEach((day, di) => {
      const card = document.createElement('div');
      card.className = 'card';
      const head = document.createElement('div');
      head.className = 'card-head';
      const rainbowHtml = day.rainbow
        ? `<span class="rainbow-chip">🌈 彩虹概率 ${day.rainbow.prob}%（${day.rainbow.time} 朝${day.rainbow.dir}看）</span>`
        : '';
      head.innerHTML = `<span>${fmtDate(day.day)} ${weatherEmoji(day.code)} ${rainbowHtml}</span><span class="city-tag">${current.name}</span>`;
      card.appendChild(head);
      card.insertAdjacentHTML('beforeend', eventRow(day, day.morning, '朝霞', `日出 ${day.sunrise}`, '🌅', `${di}-m`));
      card.insertAdjacentHTML('beforeend', eventRow(day, day.evening, '晚霞', `日落 ${day.sunset}`, '🌇', `${di}-e`));
      cardsEl.appendChild(card);
    });
  }

  function initEventMap(el, cfg) {
    const center = [cfg.lat, cfg.lon];
    const map = L.map(el, { zoomControl: true }).setView(center, 9);
    const osm = L.tileLayer(OSM_URL, { attribution: '© OpenStreetMap', maxZoom: 18 });
    const esri = L.tileLayer(ESRI_URL, { attribution: '© Esri', maxZoom: 18 });
    osm.addTo(map);
    L.control.layers({ 街道: osm, 卫星: esri }, null, { position: 'topright' }).addTo(map);
    L.marker(center).addTo(map);
    const color = scoreColor(cfg.score);
    L.circle(center, { radius: 50000, color, weight: 2, fillColor: color, fillOpacity: 0.15 }).addTo(map);
    const pos = SunCalc.getPosition(new Date(cfg.instant), cfg.lat, cfg.lon);
    const bearing = (((pos.azimuth * 180) / Math.PI + 180) % 360 + 360) % 360;
    const dest = destPoint(cfg.lat, cfg.lon, 45, bearing);
    L.polyline([center, dest], { color: '#ffd24d', weight: 2, dashArray: '6 6' }).addTo(map);
    return map;
  }

  // toggle 事件在部分浏览器不冒泡，用捕获阶段委托保证可靠触发
  cardsEl.addEventListener('toggle', e => {
    const details = e.target;
    if (!details || details.tagName !== 'DETAILS' || !details.classList.contains('map-wrap')) return;
    if (!details.open) return;
    const mapEl = details.querySelector('.map');
    if (!mapEl) return;
    if (mapEl.dataset.init === '1') {
      const m = maps[mapEl.id];
      if (m) setTimeout(() => m.invalidateSize(), 60);
      return;
    }
    const cfg = JSON.parse(mapEl.dataset.cfg);
    const m = initEventMap(mapEl, cfg);
    maps[mapEl.id] = m;
    mapEl.dataset.init = '1';
    setTimeout(() => m.invalidateSize(), 80);
  }, true);

  function ensurePicker() {
    if (pickerMap) return pickerMap;
    const map = L.map(pickerMapEl, { zoomControl: true }).setView([current.lat, current.lon], 10);
    L.tileLayer(OSM_URL, { attribution: '© OpenStreetMap', maxZoom: 18 }).addTo(map);
    pickerMarker = L.marker([current.lat, current.lon]).addTo(map);
    map.on('click', e => {
      pickerMarker.setLatLng(e.latlng);
      setLocation(+e.latlng.lat.toFixed(4), +e.latlng.lng.toFixed(4), '已选位置');
      closePicker();
    });
    pickerMap = map;
    return map;
  }

  function openPicker() {
    mapModal.classList.remove('hidden');
    const m = ensurePicker();
    m.setView([current.lat, current.lon], Math.max(m.getZoom(), 8));
    if (pickerMarker) pickerMarker.setLatLng([current.lat, current.lon]);
    setTimeout(() => m.invalidateSize(), 60);
  }

  function closePicker() {
    mapModal.classList.add('hidden');
  }

  function setLocation(lat, lon, name) {
    current = { lat, lon, name };
    citySel.value = '';
    saveLocation();
    loadForecast();
  }

  async function locateByIp() {
    const sources = [
      async () => {
        const r = await fetch('https://ipwho.is/');
        if (!r.ok) throw new Error('ipwho fail');
        const j = await r.json();
        if (!j.success || !j.latitude) throw new Error('no data');
        return { lat: +j.latitude, lon: +j.longitude, name: j.city || j.region || '当前位置' };
      },
      async () => {
        const r = await fetch('https://ipapi.co/json/');
        if (!r.ok) throw new Error('ipapi fail');
        const j = await r.json();
        if (!j.latitude) throw new Error('no data');
        return { lat: +j.latitude, lon: +j.longitude, name: j.city || j.region || '当前位置' };
      },
    ];
    for (const s of sources) {
      try { return await s(); } catch (e) { /* 尝试下一个 */ }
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
    for (const c of CITIES) {
      const o = document.createElement('option');
      o.value = c.name;
      o.textContent = c.name;
      citySel.appendChild(o);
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

  async function loadForecast() {
    statusEl.textContent = `正在加载 ${current.name} 的预报…（EC + GFS 双模型 + 气溶胶）`;
    try {
      const { fc, aq } = await fetchAll(current.lat, current.lon);
      render(fc, aq);
      const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      statusEl.textContent = `已更新 ${now} · ${current.name} · EC/GFS 双模型`;
    } catch (e) {
      cardsEl.innerHTML = '';
      statusEl.textContent = '加载失败：请检查网络后点 🔄 重试';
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
    loadForecast();
    loadPublicUrl();
  }

  init();
})();

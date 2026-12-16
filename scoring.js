(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GlowScoring = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // WMO 天气代码中的降水/雾/雷暴类
  const RAIN_CODES = new Set([45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99]);
  const pad = n => String(n).padStart(2, '0');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // 总云量：30%~70% 最理想，太少颜色平淡，太多遮天蔽日
  function scoreCloud(total) {
    if (total < 5) return 20;
    if (total < 30) return 20 + (total - 5) * (80 / 25);
    if (total <= 70) return 100;
    if (total <= 90) return 100 - (total - 70) * 3;
    return Math.max(5, 40 - (total - 90) * 3);
  }
  // 高层云（卷云）：霞光最佳画布
  function scoreHigh(h) {
    if (h < 2) return 10;
    if (h < 15) return 10 + (h - 2) * (70 / 13);
    return Math.min(100, 80 + (h - 15) * 0.5);
  }
  // 低云：太厚挡住霞光
  function scoreLow(l) {
    if (l <= 30) return 100;
    if (l <= 60) return 100 - (l - 30) * (40 / 30);
    return Math.max(10, 60 - (l - 60) * 1.25);
  }
  // 湿度：40%~75% 颜色最浓
  function scoreHumidity(h) {
    if (h >= 40 && h <= 75) return 100;
    if (h >= 30 && h < 40) return 80 + (h - 30) * 2;
    if (h > 75 && h <= 90) return 100 - (h - 75) * 2;
    if (h < 30) return Math.max(30, 80 - (30 - h) * 5);
    return Math.max(20, 70 - (h - 90) * 5);
  }
  // 降水概率
  function scorePrecip(p) {
    if (p <= 20) return 100;
    if (p <= 60) return 100 - (p - 20) * 1.5;
    return Math.max(10, 40 - (p - 60));
  }

  function eventScore(i, hourly) {
    const cloud = hourly.cloud_cover[i];
    const high = hourly.cloud_cover_high[i];
    const low = hourly.cloud_cover_low[i];
    const mid = hourly.cloud_cover_mid[i];
    const humidity = hourly.relative_humidity_2m[i];
    const precipProb = hourly.precipitation_probability[i];
    const code = hourly.weather_code[i];
    let score = 0.35 * scoreCloud(cloud) + 0.25 * scoreHigh(high) + 0.15 * scoreLow(low)
      + 0.15 * scoreHumidity(humidity) + 0.10 * scorePrecip(precipProb);
    const raining = RAIN_CODES.has(code);
    if (raining) score = Math.min(45, score * 0.45);
    return { score: Math.round(clamp(score, 0, 100)), raining, cloud, high, mid, low, humidity, precipProb, code };
  }

  function hourIndexOf(timeIdx, prefix) {
    return timeIdx.has(prefix) ? timeIdx.get(prefix) : -1;
  }

  function windowIndices(times, timeIdx, day, h1, h2) {
    const out = [];
    for (let h = Math.max(0, h1); h <= Math.min(23, h2); h++) {
      const i = hourIndexOf(timeIdx, `${day}T${pad(h)}:00`);
      if (i >= 0) out.push(i);
    }
    return out;
  }

  function pickBest(hourly, indices) {
    let best = null;
    for (const i of indices) {
      const e = eventScore(i, hourly);
      if (!best || e.score > best.score) best = e;
    }
    return best;
  }

  function decorate(ev, day, endHour, anchorHour) {
    if (!ev) return null;
    const chips = [];
    const t = ev.cloud;
    chips.push({ text: `总云量 ${t}%`, tone: (t >= 25 && t <= 75) ? 'good' : (t > 88 ? 'warn' : '') });
    chips.push({ text: `高层云 ${ev.high}%`, tone: ev.high >= 15 ? 'good' : '' });
    if (ev.low > 55) chips.push({ text: `低云 ${ev.low}%`, tone: 'warn' });
    const h = ev.humidity;
    chips.push({ text: `湿度 ${h}%`, tone: (h >= 40 && h <= 75) ? 'good' : ((h > 88 || h < 25) ? 'warn' : '') });
    if (ev.precipProb > 25) chips.push({ text: `降水概率 ${ev.precipProb}%`, tone: 'warn' });
    if (ev.raining) chips.push({ text: '该时段有降水', tone: 'warn' });
    const dayStart = new Date(day + 'T00:00');
    const end = new Date(dayStart.getTime() + endHour * 3600e3);
    const passed = Date.now() >= end.getTime();
    return { score: ev.score, chips, passed, low: ev.low, mid: ev.mid, high: ev.high, hour: anchorHour, raining: ev.raining };
  }

  function computeDayEvents(data) {
    const out = [];
    const { daily, hourly } = data;
    // 小时索引表：608 格点批量计算时避免线性扫描
    const timeIdx = new Map();
    for (let i = 0; i < hourly.time.length; i++) timeIdx.set(hourly.time[i], i);
    for (let d = 0; d < daily.time.length; d++) {
      const day = daily.time[d];
      const sr = daily.sunrise[d];
      const ss = daily.sunset[d];
      const srH = +sr.slice(11, 13);
      const ssH = +ss.slice(11, 13);
      const mIdx = windowIndices(hourly.time, timeIdx, day, srH, srH + 1);
      const eIdx = windowIndices(hourly.time, timeIdx, day, ssH - 1, ssH);
      out.push({
        day,
        sunrise: sr.slice(11, 16),
        sunset: ss.slice(11, 16),
        code: daily.weather_code[d],
        morning: decorate(pickBest(hourly, mIdx), day, srH + 2, srH),
        evening: decorate(pickBest(hourly, eIdx), day, ssH + 1, ssH),
      });
    }
    return out;
  }

  function rating(score) {
    if (score >= 78) return { label: '极佳', emoji: '🔥', level: 1 };
    if (score >= 60) return { label: '不错', emoji: '👍', level: 2 };
    if (score >= 40) return { label: '一般', emoji: '😐', level: 3 };
    if (score >= 22) return { label: '较差', emoji: '🙁', level: 4 };
    return { label: '渺茫', emoji: '🌫️', level: 5 };
  }

  // 从多模型响应中提取单一模型的归一化数据
  function extractModel(hourly, suffix) {
    const get = k => hourly[k + '_' + suffix];
    return {
      time: hourly.time,
      cloud_cover: get('cloud_cover'),
      cloud_cover_low: get('cloud_cover_low'),
      cloud_cover_mid: get('cloud_cover_mid'),
      cloud_cover_high: get('cloud_cover_high'),
      relative_humidity_2m: get('relative_humidity_2m'),
      precipitation: get('precipitation'),
      precipitation_probability: get('precipitation_probability'),
      weather_code: get('weather_code'),
    };
  }

  function extractDailyModel(daily, suffix) {
    const get = k => daily[k + '_' + suffix];
    return { time: daily.time, sunrise: get('sunrise'), sunset: get('sunset'), weather_code: get('weather_code') };
  }

  // 彩虹三要素：阵雨概率、云量间隙（太阳能漏出来）、太阳高度角 0°~45°
  function rainbowChance(precipProb, cloud, sunElevDeg) {
    if (!isFinite(sunElevDeg) || sunElevDeg < 0 || sunElevDeg > 45) return 0;
    const fP = Math.max(0, 1 - Math.abs(precipProb - 50) / 50);
    const fC = Math.max(0, 1 - Math.abs(cloud - 50) / 60);
    const fE = Math.max(0, 1 - Math.abs(sunElevDeg - 20) / 25);
    return Math.round(Math.min(85, fP * fC * fE * 85));
  }

  // 气溶胶光学厚度（AOD）：适中时增强散射，过重时颜色发灰
  function aerosolInfo(aod) {
    if (aod == null || isNaN(aod)) return { adj: 0, tone: '', label: '' };
    if (aod < 0.1) return { adj: 2, tone: 'good', label: '空气通透' };
    if (aod < 0.35) return { adj: 4, tone: 'good', label: '散射条件好' };
    if (aod < 0.7) return { adj: 0, tone: '', label: '气溶胶适中' };
    if (aod < 1.2) return { adj: -5, tone: 'warn', label: '霾偏多' };
    return { adj: -12, tone: 'warn', label: '污染/沙尘' };
  }

  function applyAerosol(score, aod) {
    return Math.round(clamp(score + aerosolInfo(aod).adj, 0, 100));
  }

  // ---------- 坐标转换（WGS-84 ↔ GCJ-02，适配高德/腾讯等国内瓦片） ----------
  const EARTH_A = 6378245.0;
  const EARTH_EE = 0.00669342162296594323;

  function outOfChina(lat, lon) {
    return !(lon > 72.004 && lon < 137.8347 && lat > 0.8293 && lat < 55.8271);
  }

  function transformLat(x, y) {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0 / 3.0;
    return ret;
  }

  function transformLon(x, y) {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0 / 3.0;
    return ret;
  }

  function wgs84ToGcj02(lat, lon) {
    if (outOfChina(lat, lon)) return [lat, lon];
    let dLat = transformLat(lon - 105.0, lat - 35.0);
    let dLon = transformLon(lon - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - EARTH_EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((EARTH_A * (1 - EARTH_EE)) / (magic * sqrtMagic)) * Math.PI);
    dLon = (dLon * 180.0) / ((EARTH_A / sqrtMagic) * Math.cos(radLat) * Math.PI);
    return [lat + dLat, lon + dLon];
  }

  function gcj02ToWgs84(lat, lon) {
    if (outOfChina(lat, lon)) return [lat, lon];
    const g = wgs84ToGcj02(lat, lon);
    return [lat * 2 - g[0], lon * 2 - g[1]];
  }

  // ---------- 最近城市反查（离线，基于内置城市库） ----------
  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad;
    const dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function nearestCity(lat, lon, cities) {
    let best = null;
    let bestD = Infinity;
    for (const c of cities) {
      const d = haversineKm(lat, lon, c.lat, c.lon);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best ? { name: best.name, province: best.province, dist: bestD } : null;
  }

  return {
    computeDayEvents, rating, eventScore,
    scoreCloud, scoreHigh, scoreLow, scoreHumidity, scorePrecip,
    extractModel, extractDailyModel, rainbowChance, aerosolInfo, applyAerosol,
    wgs84ToGcj02, gcj02ToWgs84, outOfChina, haversineKm, nearestCity,
  };
});

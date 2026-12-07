/* Aether — live weather and air quality.
 *
 * Load it AFTER script.js:
 *   <script src="script.js"></script>
 *   <script src="live.js"></script>
 *
 * Data: Open-Meteo forecast API + CAMS air-quality API.
 *   No API key, CORS enabled, free for non-commercial use (CC BY 4.0).
 *   Credit "Weather and air quality data by Open-Meteo.com" on the page.
 *
 * AQI: Open-Meteo only ships US and European AQI, so the Indian National AQI
 * is computed here from the last 24 hours of PM2.5 and PM10 using the CPCB
 * breakpoints (cpcb.nic.in, "About National Air Quality Index").
 */

// ---------- the 12 cities, with coordinates ----------
const PLACES = {
  Delhi: [28.6139, 77.209],
  Mumbai: [19.076, 72.8777],
  Bengaluru: [12.9716, 77.5946],
  Chennai: [13.0827, 80.2707],
  Kolkata: [22.5726, 88.3639],
  Hyderabad: [17.385, 78.4867],
  Pune: [18.5204, 73.8567],
  Ahmedabad: [23.0225, 72.5714],
  Jaipur: [26.9124, 75.7873],
  Lucknow: [26.8467, 80.9462],
  Bhopal: [23.2599, 77.4126],
  Indore: [22.7196, 75.8577]
};

// ---------- WMO weather codes -> the page's wording and icons ----------
const WMO = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Freezing fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
  85: 'Snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail'
};

// ---------- CPCB AQI breakpoints: [C low, C high, AQI low, AQI high] ----------
const CPCB = {
  pm25: [[0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200],
         [91, 120, 201, 300], [121, 250, 301, 400], [251, 500, 401, 500]],
  pm10: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200],
         [251, 350, 201, 300], [351, 430, 301, 400], [431, 600, 401, 500]]
};

const TTL = 10 * 60 * 1000;      // refetch a city after 10 minutes
const cache = new Map();         // city name -> { at, data }

const demoForecast = window.forecastFor;   // original demo renderer
const demoShowView = window.showView;

// ---------- helpers ----------
const round = (n) => Math.round(n);

function mean(values) {
  const v = (values || []).filter((x) => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}

function subIndex(conc, bands) {
  const c = Math.floor(conc);            // CPCB truncates the concentration
  for (const [cLow, cHigh, iLow, iHigh] of bands) {
    if (c <= cHigh) return Math.round(((iHigh - iLow) / (cHigh - cLow)) * (c - cLow) + iLow);
  }
  return 500;
}

function cpcbAqi(pm25, pm10) {
  return Math.max(subIndex(pm25, CPCB.pm25), subIndex(pm10, CPCB.pm10));
}

function category(aqi) {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Satisfactory';
  if (aqi <= 200) return 'Moderate';
  if (aqi <= 300) return 'Poor';
  if (aqi <= 400) return 'Very Poor';
  return 'Severe';
}

function compass(deg) {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return '';
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
}

// ---------- one city: weather + air ----------
async function getPlace(name) {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < TTL) return hit.data;

  const [lat, lon] = PLACES[name];

  const wx = new URL('https://api.open-meteo.com/v1/forecast');
  wx.search = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: 'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max,wind_direction_10m_dominant',
    timezone: 'Asia/Kolkata',
    forecast_days: '7'
  });

  const aq = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
  aq.search = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    hourly: 'pm2_5,pm10',
    past_days: '1',
    forecast_days: '1',
    timezone: 'Asia/Kolkata'
  });

  const [wRes, aRes] = await Promise.all([fetch(wx), fetch(aq)]);
  if (!wRes.ok || !aRes.ok) throw new Error('weather ' + wRes.status + ' / air ' + aRes.status);

  const weather = await wRes.json();
  const air = await aRes.json();

  // CPCB sub-indices are defined on 24-hour means, so average the last 24 hours.
  const pm25 = mean((air.hourly && air.hourly.pm2_5 || []).slice(-24));
  const pm10 = mean((air.hourly && air.hourly.pm10 || []).slice(-24));
  if (!Number.isFinite(pm25) && !Number.isFinite(pm10)) throw new Error('no PM data');

  const aqi = cpcbAqi(Number.isFinite(pm25) ? pm25 : 0, Number.isFinite(pm10) ? pm10 : 0);
  const data = { weather, pm25, pm10, aqi, cat: category(aqi), at: new Date() };

  cache.set(name, { at: Date.now(), data });
  return data;
}

function applyToCity(name, data) {
  const city = CITIES.find((c) => c.name === name);
  if (!city) return;
  const cur = data.weather.current || {};
  if (Number.isFinite(cur.temperature_2m)) city.temp = round(cur.temperature_2m);
  if (Number.isFinite(cur.relative_humidity_2m)) city.hum = round(cur.relative_humidity_2m);
  if (Number.isFinite(cur.wind_speed_10m)) city.wind = round(cur.wind_speed_10m);
  city.desc = WMO[cur.weather_code] || city.desc;
  city.aqi = data.aqi;
  city.cat = data.cat;
  city.pm25 = Number.isFinite(data.pm25) ? round(data.pm25) : null;
  city.pm10 = Number.isFinite(data.pm10) ? round(data.pm10) : null;
  city.live = true;
}

async function loadCity(name) {
  if (!PLACES[name]) return null;
  try {
    const data = await getPlace(name);
    applyToCity(name, data);
    return data;
  } catch (err) {
    console.error('[Aether] live data failed for ' + name, err);
    return null;
  }
}

async function loadAll() {
  const names = CITIES.map((c) => c.name);
  await Promise.all(names.map(loadCity));
  if (state.view === 'map') renderCityViews();
  stampUpdated(state.city);
}

// ---------- the page's own renderer, fed with live days ----------
window.forecastFor = function (city) {
  const hit = cache.get(city.name);
  if (!hit) return demoForecast(city);          // demo until that city loads
  const d = hit.data.weather.daily;
  return d.time.map((iso, i) => {
    const day = new Date(iso + 'T12:00:00+05:30');
    return {
      date: day.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      day: day.toLocaleDateString('en-IN', { weekday: 'long' }),
      cond: WMO[d.weather_code[i]] || '',
      min: round(d.temperature_2m_min[i]),
      max: round(d.temperature_2m_max[i]),
      rain: (d.precipitation_probability_max || [])[i] || 0,
      wind: compass(d.wind_direction_10m_dominant[i]) + ', up to ' + round(d.wind_speed_10m_max[i]) + ' km/h'
    };
  });
};

// ---------- "updated at" line ----------
function stampUpdated(name) {
  const now = new Date();
  const time = now.toLocaleTimeString('en-IN', {
    hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata', hour12: false
  });
  const day = now.toLocaleDateString('en-IN', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata'
  });

  const banner = document.querySelector('.banner');
  if (banner) {
    banner.textContent = 'Live weather and air quality from Open-Meteo, updated ' + time +
      ' IST. AQI is calculated from PM2.5 and PM10 with CPCB breakpoints on modelled data, ' +
      'so it can differ from your nearest CPCB station.';
  }

  const el = document.querySelector('#view-home .report time');
  if (el && cache.has(name)) {
    el.dateTime = now.toISOString();
    el.textContent = day + ', ' + time + ' IST · live';
  }
}

// ---------- wiring ----------
document.getElementById('signin-form').addEventListener('submit', async () => {
  await loadCity(state.city);
  renderCityViews();
  stampUpdated(state.city);
});

document.getElementById('header-city').addEventListener('change', async (e) => {
  await loadCity(e.target.value);
  renderCityViews();
  stampUpdated(e.target.value);
});

// The 12-city table only needs to be live when you look at it.
window.showView = function (view) {
  demoShowView(view);
  if (view === 'map') loadAll();
};

// Keep the selected city fresh while the tab stays open.
setInterval(async () => {
  if (!state.city || !state.name) return;
  cache.delete(state.city);
  const data = await loadCity(state.city);
  if (data) {
    renderCityViews();
    stampUpdated(state.city);
  }
}, TTL);

// Fill the open city straight away if someone signs in again later.
window.addEventListener('online', () => { cache.clear(); });

"use strict";

const conditions = [
  { codes: [0], name: "صاف", symbol: "clear" },
  { codes: [1, 2], name: "کمی ابری", symbol: "partly-cloudy" },
  { codes: [3], name: "ابری", symbol: "cloudy" },
  { codes: [45, 48], name: "مه", symbol: "fog" },
  { codes: [51, 53, 55, 56, 57], name: "نم نم باران", symbol: "drizzle" },
  { codes: [61, 63, 65, 66, 67], name: "باران", symbol: "rain" },
  { codes: [71, 73, 75, 77], name: "برف", symbol: "snow" },
  { codes: [80, 81, 82], name: "رگبار باران", symbol: "rain-showers" },
  { codes: [85, 86], name: "رگبار برف", symbol: "snow-showers" },
  { codes: [95, 96, 99], name: "رعد و برق", symbol: "thunderstorm" }
];
const currentFields = ["temperature_2m", "apparent_temperature", "relative_humidity_2m", "wind_speed_10m", "weather_code", "is_day"];
const dailyFields = ["weather_code", "temperature_2m_max", "temperature_2m_min", "precipitation_probability_max"];
const cacheLifetime = 30 * 60 * 1000;
const number = new Intl.NumberFormat("fa-IR", { useGrouping: false, maximumFractionDigits: 1 });
const weekday = new Intl.DateTimeFormat("fa-IR", { weekday: "long", timeZone: "UTC" });
const form = document.getElementById("search-form");
const query = document.getElementById("query");
const submit = document.getElementById("submit");
const choices = document.getElementById("choices");
const recentButtons = document.getElementById("recent-buttons");
const source = document.getElementById("source");
let recentCities = readStored("observatory:recent");
let unit = readStored("observatory:unit") === "F" ? "F" : "C";
let displayedWeather = null;

function getCondition(code) {
  // The symbol name also selects the matching landscape treatment.
  for (const condition of conditions) {
    if (condition.codes.includes(code)) return condition;
  }
  return { name: "نامشخص", symbol: "unknown" };
}

function readStored(key) {
  // Invalid JSON and unavailable storage both behave like a missing entry.
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  // A full or disabled store must still allow the live bulletin to work.
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // The displayed response and current preferences are already held in memory.
  }
}

function cacheKey(city) {
  // Preserve the exact coordinates from geocoding across languages and visits.
  return `weather:${city.latitude}:${city.longitude}`;
}

function validCity(city) {
  // Only present real place names with usable forecast coordinates.
  return typeof city?.name === "string" && city.name.trim() !== "" &&
    Number.isFinite(city.latitude) && Math.abs(city.latitude) <= 90 &&
    Number.isFinite(city.longitude) && Math.abs(city.longitude) <= 180;
}

function validWeather(data) {
  // Check all seven parallel rows before replacing the last good bulletin.
  const current = data?.current;
  const daily = data?.daily;
  if (!current || !daily || typeof current.time !== "string" || !current.time ||
      ![0, 1].includes(current.is_day)) return false;
  for (const field of currentFields) {
    if (!Number.isFinite(current[field])) return false;
  }
  for (const field of dailyFields) {
    if (!Array.isArray(daily[field]) || daily[field].length !== 7 ||
        !daily[field].every(Number.isFinite)) return false;
  }
  if (!Array.isArray(daily.time) || daily.time.length !== 7) return false;
  for (const date of daily.time) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date + "T00:00:00Z"))) return false;
  }
  return true;
}

function locationLine(city) {
  // Omit optional province or country names when the API leaves them blank.
  const parts = [];
  for (const part of [city.admin1, city.country]) {
    if (typeof part === "string" && part.trim()) parts.push(part);
  }
  return parts.join("، ");
}

function showMessage(text, error = false) {
  // Use the same live region for progress, results and recoverable errors.
  const message = document.getElementById("message");
  message.textContent = text;
  message.classList.toggle("error", error);
}

function setLoading(loading) {
  // A single busy state prevents overlapping searches and city selections.
  submit.disabled = loading;
  for (const button of document.querySelectorAll("#choices button, #recent-buttons button")) {
    button.disabled = loading;
  }
}

async function fetchJSON(url) {
  // Treat HTTP failures, timeouts and invalid JSON as failed requests.
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}

function cityButton(city, label) {
  // Both recent cities and search results use the same weather-loading path.
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", function selectCity() {
    // Guard the selection while another API request is active.
    if (!submit.disabled) loadWeather(city);
  });
  return button;
}

function renderRecentCities() {
  // Add location details when names alone cannot distinguish recent cities.
  recentButtons.replaceChildren();
  for (const city of recentCities) {
    let label = city.name;
    for (const other of recentCities) {
      if (city !== other && city.name === other.name) {
        const region = locationLine(city);
        const coordinates = `(${city.latitude}, ${city.longitude})`;
        label = `${city.name} — ${region || coordinates}`;
        if (region && region === locationLine(other)) {
          label += ` ${coordinates}`;
          break;
        }
      }
    }
    recentButtons.append(cityButton(city, label));
  }
  document.getElementById("recent").hidden = !recentCities.length;
}

function rememberCity(city) {
  // Promote the displayed place and keep at most four other distinct cities.
  const next = [city];
  for (const previous of recentCities) {
    if (cacheKey(previous) !== cacheKey(city) && next.length < 5) next.push(previous);
  }
  recentCities = next;
  writeStored("observatory:recent", recentCities);
  renderRecentCities();
}

async function searchCity(event) {
  // Handle Enter and the submit button through one native form event.
  event.preventDefault();
  if (submit.disabled) return;
  choices.replaceChildren();
  const name = query.value.trim();
  if (!name) {
    showMessage("لطفا نام شهر را وارد کنید", true);
    query.focus();
    return;
  }
  setLoading(true);
  showMessage("در حال جستجوی شهر…");
  try {
    const params = new URLSearchParams({ name, count: 5, language: "fa" });
    const data = await fetchJSON(`https://geocoding-api.open-meteo.com/v1/search?${params}`);
    if (!data || typeof data !== "object" || Array.isArray(data) ||
        ("results" in data && !Array.isArray(data.results))) throw new Error("Invalid search");
    const results = (data.results || []).filter(validCity);
    if (!results.length && data.results?.length) throw new Error("Invalid coordinates");
    if (!results.length) {
      showMessage("شهری با این نام پیدا نشد", true);
    } else if (results.length === 1) {
      await loadWeather(results[0]);
    } else {
      showMessage("شهر مورد نظر را انتخاب کنید.");
      for (const city of results) {
        const button = cityButton(city, city.name);
        const details = document.createElement("small");
        details.textContent = locationLine(city);
        button.append(details);
        choices.append(button);
      }
    }
  } catch {
    showMessage("جستجوی شهر با مشکل مواجه شد. اتصال اینترنت خود را بررسی کنید.", true);
  } finally {
    setLoading(false);
  }
}

async function loadWeather(city) {
  // Fresh cache skips the network. Expired cache survives an unsuccessful refresh.
  choices.replaceChildren();
  setLoading(true);
  showMessage("در حال دریافت اطلاعات هوا…");
  const key = cacheKey(city);
  let entry = readStored(key);
  if (!Number.isFinite(entry?.savedAt) || entry.savedAt <= 0 ||
      entry.savedAt > Date.now() || !validWeather(entry.data)) entry = null;
  let origin = "cache";
  try {
    if (!entry || Date.now() - entry.savedAt >= cacheLifetime) {
      const params = new URLSearchParams({
        latitude: city.latitude, longitude: city.longitude,
        current: currentFields.join(","), daily: dailyFields.join(","),
        timezone: "auto", forecast_days: 7
      });
      const data = await fetchJSON(`https://api.open-meteo.com/v1/forecast?${params}`);
      if (!validWeather(data)) throw new Error("Incomplete forecast");
      entry = { savedAt: Date.now(), data };
      writeStored(key, entry);
      origin = "live";
    }
  } catch {
    if (!entry) {
      showMessage(`دریافت اطلاعات هوای ${city.name} امکان‌پذیر نبود. دوباره تلاش کنید.`, true);
      return;
    }
    origin = "stale";
  } finally {
    setLoading(false);
  }
  renderWeather(city, entry, origin);
  rememberCity(city);
}

function temperature(value) {
  // Always start with original Celsius and round only the displayed value.
  const degrees = unit === "F" ? value * 9 / 5 + 32 : value;
  return number.format(Math.round(degrees) || 0);
}

function renderMeasurements() {
  // Unit changes redraw temperatures from the same observation and daily rows.
  const { current, daily } = displayedWeather;
  document.getElementById("degrees").textContent = temperature(current.temperature_2m);
  document.getElementById("unit").textContent = "°" + unit;
  document.getElementById("apparent").textContent = temperature(current.apparent_temperature) + "°" + unit;
  const forecast = document.getElementById("forecast");
  forecast.replaceChildren();
  for (let i = 0; i < daily.time.length; i++) {
    const day = document.getElementById("day-template").content.cloneNode(true);
    const condition = getCondition(daily.weather_code[i]);
    day.querySelector("h3").textContent = i === 0 ? "امروز" : weekday.format(new Date(daily.time[i] + "T00:00:00Z"));
    day.querySelector(".weather-icon").setAttribute("aria-label", condition.name);
    day.querySelector("use").setAttribute("href", "#icon-" + condition.symbol);
    day.querySelector(".high bdi").textContent = temperature(daily.temperature_2m_max[i]) + "°" + unit;
    day.querySelector(".low bdi").textContent = temperature(daily.temperature_2m_min[i]) + "°" + unit;
    day.querySelector(".precip bdi").textContent = number.format(daily.precipitation_probability_max[i]) + "٪";
    forecast.append(day);
  }
}

function renderWeather(city, entry, origin) {
  // Only replace the visible city once its weather has been validated.
  displayedWeather = entry.data;
  const current = displayedWeather.current;
  const condition = getCondition(current.weather_code);
  const card = document.getElementById("weather-card");
  card.className = "weather-card";
  card.classList.add(condition.symbol, current.is_day ? "is-day" : "is-night");
  document.getElementById("weather-scene").append(document.getElementById("landscape"));
  document.getElementById("city-name").textContent = city.name;
  document.getElementById("location").textContent = locationLine(city);
  document.getElementById("condition").textContent = condition.name;
  let icon = "#icon-" + condition.symbol;
  if (!current.is_day && condition.symbol === "clear") icon = "#moon";
  if (!current.is_day && condition.symbol === "partly-cloudy") icon = "#moon-cloud";
  document.getElementById("current-icon").setAttribute("href", icon);
  document.getElementById("humidity").textContent = number.format(current.relative_humidity_2m) + "٪";
  document.getElementById("wind").textContent = number.format(current.wind_speed_10m) + " km/h";
  const minutes = number.format(Math.floor((Date.now() - entry.savedAt) / 60000));
  source.classList.toggle("stale", origin === "stale");
  if (origin === "live") source.textContent = "آخرین دریافت: همین حالا";
  else if (origin === "cache") source.textContent = `داده از حافظه موقت، دریافت شده در ${minutes} دقیقه پیش`;
  else source.textContent = `داده قدیمی — دریافت اطلاعات جدید امکان‌پذیر نبود. آخرین دریافت: ${minutes} دقیقه پیش`;
  renderMeasurements();
  document.getElementById("welcome").hidden = true;
  document.getElementById("current").hidden = false;
  document.getElementById("week").hidden = false;
  showMessage("");
}

function displayUnit() {
  // Keep the visual switch and screen reader state in agreement.
  for (const button of document.querySelectorAll(".units button")) {
    button.setAttribute("aria-pressed", String(button.value === unit));
  }
}

function changeUnit(event) {
  // Store the preference even when the first city has not been selected yet.
  unit = event.currentTarget.value;
  writeStored("observatory:unit", unit);
  displayUnit();
  if (displayedWeather) renderMeasurements();
}

recentCities = Array.isArray(recentCities) ? recentCities.filter(validCity).slice(0, 5) : [];
renderRecentCities();
displayUnit();
form.addEventListener("submit", searchCity);
for (const button of document.querySelectorAll(".units button")) {
  button.addEventListener("click", changeUnit);
}

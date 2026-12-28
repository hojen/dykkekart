// Koordinater: tolker det folk limer inn, og formaterer for visning.
//
// parseCoord forstår desimalgrader (69.6503, 18.9560), norsk desimalkomma,
// grader og minutter (N 69° 39.018′ Ø 18° 57.360′), grader, minutter og sekunder,
// UTM (sone 33 hvis ingen sone står) og lenker fra Google Maps.

const DEG = Math.PI / 180;
const NUMBER = /-?\d+(?:\.\d+)?/g;

// WGS84-ellipsoiden og UTM-projeksjonen
const A = 6378137;
const F = 1 / 298.257223563;
const K0 = 0.9996;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const DEFAULT_UTM_ZONE = 33;

export function isValidLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

// Gir { lat, lng } eller null hvis teksten ikke kan tolkes
export function parseCoord(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  const point = /^https?:/i.test(raw) ? fromMapLink(raw) : fromText(normalise(raw));
  return point && isValidLatLng(point.lat, point.lng) ? point : null;
}

function fromMapLink(url) {
  const match = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(url)
    ?? /(-?\d{1,2}\.\d+)\s*(?:,|%2C)\s*(-?\d{1,3}\.\d+)/i.exec(url);
  return match ? { lat: Number(match[1]), lng: Number(match[2]) } : null;
}

// Gjør om ord og tegn til en felles form: N/S/E/W, punktum som desimaltegn, ° ' "
function normalise(raw) {
  const text = raw.toUpperCase()
    .replace(/WGS\s*84|EUREF\s*89|ETRS\s*89/g, ' ')
    .replace(/NORD/g, ' N ').replace(/ØST/g, ' E ').replace(/VEST/g, ' W ').replace(/SØR|SYD/g, ' S ')
    .replace(/LATITUDE|LONGITUDE|LAT|LONG|LON|LNG|BREDDE|LENGDE/g, ' ')
    .replace(/Ø/g, 'E')
    .replace(/[º˚]/g, '°').replace(/[’′‘´`]/g, "'").replace(/[″”“]|''/g, '"');
  // Uten punktum i teksten er komma desimaltegn: «69,6503, 18,9560»
  return text.includes('.') ? text : text.replace(/\b(\d{1,3}),(\d)/g, '$1.$2');
}

function fromText(text) {
  const numbers = (text.match(NUMBER) ?? []).map(Number);
  const looksLikeUtm = numbers.some((number) => Math.abs(number) >= 1000);
  return looksLikeUtm ? fromUtmNumbers(numbers) : fromDegrees(text);
}

function fromUtmNumbers(numbers) {
  const metres = numbers.filter((number) => Math.abs(number) >= 1000);
  if (metres.length !== 2) return null;
  const northing = Math.max(...metres);
  const easting = Math.min(...metres);
  if (northing < 1e6 || easting < -1e6 || easting > 2e6) return null;
  const zones = numbers.filter((number) => Number.isInteger(number) && number >= 1 && number <= 60);
  return fromUtm(easting, northing, zones[zones.length - 1] ?? DEFAULT_UTM_ZONE);
}

function fromDegrees(text) {
  // «V» alene betyr vest. («Ø» er allerede gjort om til E.)
  const western = text.replace(/(^|[^A-Z])V(?![A-Z])/g, '$1W');
  const numbers = (western.match(NUMBER) ?? []).map(Number);
  const count = numbers.length;
  if (count < 2) return null;

  // 4 tall er grader og minutter, 6 tall er grader, minutter og sekunder
  const [first, second] = count === 4 || count === 6
    ? [numbers.slice(0, count / 2), numbers.slice(count / 2)]
    : [[numbers[0]], [numbers[1]]];
  let lat = toDecimalDegrees(first);
  let lng = toDecimalDegrees(second);

  // Bokstavene avgjør rekkefølge og fortegn: «Ø 18° N 69°» er lengde først
  const letters = western.replace(/[^NSEW]/g, '');
  const northSouth = letters.search(/[NS]/);
  const eastWest = letters.search(/[EW]/);
  if (northSouth >= 0 && eastWest >= 0 && eastWest < northSouth) [lat, lng] = [lng, lat];
  if (letters.includes('S')) lat = -Math.abs(lat);
  if (letters.includes('W')) lng = -Math.abs(lng);
  return { lat, lng };
}

function toDecimalDegrees([degrees, minutes = 0, seconds = 0]) {
  if (minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60) return NaN;
  const value = Math.abs(degrees) + minutes / 60 + seconds / 3600;
  return degrees < 0 ? -value : value;
}

// UTM til bredde- og lengdegrad (USGS sine rekkeutviklinger)
function fromUtm(easting, northing, zone) {
  const x = easting - 500000;
  const mu = northing / K0 / (A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi = mu
    + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const sin = Math.sin(phi);
  const cos = Math.cos(phi);
  const tan = Math.tan(phi);
  const N = A / Math.sqrt(1 - E2 * sin * sin);
  const R = A * (1 - E2) / (1 - E2 * sin * sin) ** 1.5;
  const T = tan * tan;
  const C = EP2 * cos * cos;
  const D = x / (N * K0);

  const lat = phi - (N * tan / R) * (
    D ** 2 / 2
    - (5 + 3 * T + 10 * C - 4 * C * C - 9 * EP2) * D ** 4 / 24
    + (61 + 90 * T + 298 * C + 45 * T * T - 252 * EP2 - 3 * C * C) * D ** 6 / 720
  );
  const lngFromCentralMeridian = (
    D
    - (1 + 2 * T + C) * D ** 3 / 6
    + (5 - 2 * C + 28 * T - 3 * C * C + 8 * EP2 + 24 * T * T) * D ** 5 / 120
  ) / cos;
  const centralMeridian = (zone * 6 - 183) * DEG;
  return { lat: lat / DEG, lng: (centralMeridian + lngFromCentralMeridian) / DEG };
}

// 69.65030, 18.95600
export function formatDecimal(lat, lng) {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

// N 69° 39.018′  Ø 018° 57.360′, slik det står på GPS og kartplotter
export function formatDegreesMinutes(lat, lng) {
  const part = (value, positive, negative, width) => {
    const absolute = Math.abs(value);
    let degrees = Math.floor(absolute);
    let minutes = Number(((absolute - degrees) * 60).toFixed(3));
    if (minutes >= 60) {
      degrees += 1;
      minutes = 0;
    }
    const hemisphere = value < 0 ? negative : positive;
    return `${hemisphere} ${String(degrees).padStart(width, '0')}° ${minutes.toFixed(3).padStart(6, '0')}′`;
  };
  return `${part(lat, 'N', 'S', 2)}  ${part(lng, 'Ø', 'V', 3)}`;
}

// Avstand i luftlinje mellom to punkter { lat, lng }
export function distanceKm(from, to) {
  const haversine = Math.sin((to.lat - from.lat) * DEG / 2) ** 2
    + Math.cos(from.lat * DEG) * Math.cos(to.lat * DEG) * Math.sin((to.lng - from.lng) * DEG / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(haversine));
}

// Kartet: bakgrunnskart, kartvelger, «min posisjon» og ikonene til markørene.

import * as L from 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/+esm';

export { L };

const BASEMAP_KEY = 'dykkekart.basemap';

function kartverket(layer) {
  return L.tileLayer(`https://cache.kartverket.no/v1/wmts/1.0.0/${layer}/default/webmercator/{z}/{y}/{x}.png`, {
    maxZoom: 19,
    maxNativeZoom: 18,
    attribution: '© <a href="https://www.kartverket.no/">Kartverket</a>',
  });
}

const BASEMAPS = {
  'Kart': kartverket('topo'),
  'Sjøkart': kartverket('sjokartraster'),
  'Flyfoto': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19,
    maxNativeZoom: 18,
    attribution: 'Flyfoto © Esri, Maxar, Earthstar Geographics',
  }),
  'Gråtone': kartverket('topograatone'),
};

export function createMap(elementId, { center, zoom }) {
  const map = L.map(elementId, { minZoom: 3, maxZoom: 19, zoomSnap: 0.5 }).setView(center, zoom);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  L.control.scale({ imperial: false }).addTo(map);

  // Kartvelgeren husker hva du valgte sist
  const saved = BASEMAPS[localStorage.getItem(BASEMAP_KEY)];
  (saved ?? BASEMAPS['Kart']).addTo(map);
  L.control.layers(BASEMAPS, null, { collapsed: false }).addTo(map);
  map.on('baselayerchange', (event) => localStorage.setItem(BASEMAP_KEY, event.name));

  // Stedsnavnene ved markørene skjules når kartet er zoomet langt ut
  const toggleLabels = () => map.getContainer().classList.toggle('labels-hidden', map.getZoom() < 8);
  map.on('zoomend', toggleLabels);
  toggleLabels();

  return map;
}

// Knapp som viser hvor du er. onFound får posisjonen som { lat, lng }.
export function addLocateButton(map, onFound, onError) {
  const control = L.control({ position: 'topleft' });
  control.onAdd = () => {
    const button = L.DomUtil.create('button', 'locate-button');
    button.type = 'button';
    button.title = 'Vis min posisjon';
    button.setAttribute('aria-label', 'Vis min posisjon');
    button.innerHTML = `
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
        <circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
      </svg>`;
    L.DomEvent.disableClickPropagation(button);
    button.addEventListener('click', () => map.locate({ setView: true, maxZoom: 12, enableHighAccuracy: true }));
    return button;
  };
  control.addTo(map);

  const dot = L.circleMarker([0, 0], {
    radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false,
  });
  map.on('locationfound', ({ latlng }) => {
    dot.setLatLng(latlng).addTo(map);
    onFound(latlng);
  });
  map.on('locationerror', onError);
}

// ---------- Ikoner ----------

function icon(html, size, anchor) {
  return L.divIcon({ className: 'marker', html, iconSize: size, iconAnchor: anchor });
}

export function pinIcon(difficulty, selected) {
  const classes = `pin difficulty-${difficulty}${selected ? ' selected' : ''}`;
  return icon(`<span class="${classes}"></span>`, [26, 26], [13, 13]);
}

export const parkingIcon = icon('<span class="parking-pin">P</span>', [24, 24], [12, 12]);

export const flagIcon = icon(`
  <svg width="30" height="40" viewBox="0 0 30 40">
    <path d="M3 1v39" stroke="#0b3b4b" stroke-width="3"/>
    <rect x="4" y="1" width="25" height="19" fill="#d7262e" stroke="#fff"/>
    <path d="M4 1h5l20 14v5h-5L4 6z" fill="#fff"/>
  </svg>`, [30, 40], [3, 39]);

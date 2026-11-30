import { useState, useEffect, useMemo, useCallback } from 'react';
import L from 'leaflet';
import './LandMapPage.css';
import useLeafletMap from '../../hooks/useLeafletMap';
import landService from '../../services/landService';
import { landCode, toLakhs, computeTotalValue, formatLakhs } from '../../utils/landRecord';
import LandDetailModal from './LandDetailModal';

/**
 * Verification stage → colour. Stage comes from the backend (`/land/map-nodes`)
 * and mirrors the queue endpoints, so a pin's colour always matches the
 * Land data list it would appear in. Legend, filters and pins all read this.
 */
const STAGES = [
  { key: 'draft', label: 'Draft', color: '#94a3b8' },
  { key: 'phone', label: 'Phone verification', color: '#f59e0b' },
  { key: 'physical', label: 'Physical audit', color: '#3b82f6' },
  { key: 'review', label: 'Final review', color: '#8b5cf6' },
  { key: 'verified', label: 'Verified', color: '#10b981' },
  { key: 'trainee', label: 'Trainee', color: '#ec4899' },
  { key: 'unknown', label: 'Status unavailable', color: '#64748b' },
];
const STAGE_BY_KEY = Object.fromEntries(STAGES.map((s) => [s.key, s]));
const stageOf = (node) => STAGE_BY_KEY[node.stage] || STAGE_BY_KEY.unknown;

const COORD_SOURCES = {
  'land-location': { label: 'Land GPS', exact: true },
  'land-entry': { label: 'Entry gate GPS', exact: true },
  boundary: { label: 'Boundary centre', exact: true },
  'village-seed': { label: 'Approx. — village centre', exact: false },
  'mandal-seed': { label: 'Approx. — mandal centre', exact: false },
};

// Below this zoom pins are plain dots; labels at district zoom just pile up.
const LABEL_ZOOM = 15;

const STEPS = [
  { key: 'form_status', label: 'Form submitted' },
  { key: 'call_verification_status', label: 'Phone verification' },
  { key: 'physcial_verification_status', label: 'Physical audit' },
  { key: 'verification_status', label: 'Final verification' },
];

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const areaText = (node) => {
  const acres = Number(node.total_acres) || 0;
  const guntas = Number(node.guntas) || 0;
  if (!acres && !guntas) return '—';
  return `${acres} Ac${guntas ? ` ${guntas} Gt` : ''}`;
};

const valueLakhs = (node) =>
  Number(toLakhs(node.total_value)) ||
  computeTotalValue(node.total_acres, node.guntas, toLakhs(node.price_per_acres));

/**
 * Lands that share a coordinate (several parcels pinned to the same village
 * centre, say) would sit exactly on top of each other. Fan them out on a small
 * sunflower spiral so every one stays clickable; the panel still shows the
 * true coordinate.
 */
const spreadOverlaps = (nodes) => {
  const seen = new Map();
  return nodes.map((node) => {
    const key = `${node.latitude.toFixed(5)},${node.longitude.toFixed(5)}`;
    const i = seen.get(key) || 0;
    seen.set(key, i + 1);
    if (i === 0) return { ...node, pos: [node.latitude, node.longitude] };
    const r = 0.0009 * Math.sqrt(i);
    const angle = i * 2.39996;
    return { ...node, pos: [node.latitude + r * Math.sin(angle), node.longitude + r * Math.cos(angle)] };
  });
};

const markerHtml = (node, stage, { selected, labelled }) => {
  const approx = !COORD_SOURCES[node.coord_source]?.exact;
  const cls = ['lmp-pin', labelled ? 'lmp-pin--pill' : 'lmp-pin--dot', approx && 'is-approx', selected && 'is-selected']
    .filter(Boolean)
    .join(' ');
  if (!labelled) return `<div class="${cls}" style="--pin:${stage.color}"></div>`;
  return `<div class="${cls}" style="--pin:${stage.color}">
      <span class="lmp-pin-dot"></span>
      <b>${landCode(node)}</b>
      <span class="lmp-pin-sub">${esc(areaText(node))}</span>
    </div>`;
};

export default function LandMapPage() {
  const [nodes, setNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isFallback, setIsFallback] = useState(false);

  const [selectedId, setSelectedId] = useState(null);
  const [hiddenStages, setHiddenStages] = useState([]);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [tileMode, setTileMode] = useState('STREET');
  const [showBoundaries, setShowBoundaries] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [zoom, setZoom] = useState(10);
  const [viewing, setViewing] = useState(null);

  const { containerRef, mapRef, layerGroupRef, isReady, invalidateSize, fitBounds } = useLeafletMap({
    tileMode,
    zoomControlPosition: 'bottomright',
  });

  /* ── Data ───────────────────────────────────────────────────── */

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await landService.getMapNodes();
      const list = data.data || data.result || data || [];
      setNodes(Array.isArray(list) ? list : []);
      setIsFallback(!!data.fallback);
      setError(null);
    } catch (err) {
      console.error('Failed to load land map nodes:', err);
      setNodes([]);
      setError(err?.response?.data?.message || 'Could not load lands for the map.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const placed = useMemo(
    () =>
      spreadOverlaps(
        nodes.filter((n) => Number.isFinite(Number(n.latitude)) && n.latitude !== null && n.longitude !== null)
          .map((n) => ({ ...n, latitude: Number(n.latitude), longitude: Number(n.longitude) }))
      ),
    [nodes]
  );
  const unplacedCount = nodes.length - placed.length;

  const visible = useMemo(
    () => placed.filter((n) => !hiddenStages.includes(stageOf(n).key)),
    [placed, hiddenStages]
  );

  const stageCounts = useMemo(() => {
    const counts = {};
    nodes.forEach((n) => {
      const key = stageOf(n).key;
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }, [nodes]);

  const selected = useMemo(
    () => nodes.find((n) => String(n.id) === String(selectedId)) || null,
    [nodes, selectedId]
  );
  const selectedPlaced = placed.find((n) => String(n.id) === String(selectedId));

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return nodes
      .filter((n) =>
        [landCode(n), n.id, n.farmer_name, n.farmer_phone, n.village, n.mandal, n.district]
          .some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [nodes, search]);

  /* ── Map behaviour ──────────────────────────────────────────── */

  // Track zoom so pins switch between dots and labelled pills.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const onZoom = () => setZoom(map.getZoom());
    onZoom();
    map.on('zoomend', onZoom);
    return () => map.off('zoomend', onZoom);
  }, [isReady, mapRef]);

  // Frame everything on load and whenever the stage filter changes.
  useEffect(() => {
    if (!isReady || loading || !visible.length) return;
    fitBounds(visible.map((n) => ({ lat: n.pos[0], lng: n.pos[1] })), { padding: [50, 50], maxZoom: 14 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady, loading, hiddenStages]);

  useEffect(() => invalidateSize(220), [isFullscreen, invalidateSize]);

  // The responsive layout resizes the map's box without a window resize
  // (panel stacking, sidebar collapse); re-measure or tiles paint grey.
  useEffect(() => {
    const el = containerRef.current;
    if (!isReady || !el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => mapRef.current?.invalidateSize());
    observer.observe(el);
    return () => observer.disconnect();
  }, [isReady, containerRef, mapRef]);

  useEffect(() => {
    if (!isFullscreen) return undefined;
    const onKey = (e) => e.key === 'Escape' && setIsFullscreen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const focusLand = useCallback(
    (node) => {
      setSelectedId(node.id);
      setSearch('');
      setSearchOpen(false);
      const map = mapRef.current;
      const target = placed.find((n) => String(n.id) === String(node.id));
      if (!map || !target) return;
      if (target.boundary?.length >= 3) {
        map.flyToBounds(L.latLngBounds(target.boundary), { padding: [60, 60], maxZoom: 18, duration: 0.8 });
      } else {
        map.flyTo(target.pos, Math.max(map.getZoom(), LABEL_ZOOM), { duration: 0.8 });
      }
    },
    [mapRef, placed]
  );

  /* ── Drawing ────────────────────────────────────────────────── */

  const labelled = zoom >= LABEL_ZOOM;

  useEffect(() => {
    const layerGroup = layerGroupRef.current;
    if (!isReady || !layerGroup) return;
    layerGroup.clearLayers();

    visible.forEach((node) => {
      const stage = stageOf(node);
      const isSelected = String(node.id) === String(selectedId);

      if (showBoundaries && node.boundary?.length >= 3) {
        L.polygon(node.boundary, {
          color: stage.color,
          weight: isSelected ? 3 : 2,
          opacity: 0.9,
          fillColor: stage.color,
          fillOpacity: isSelected ? 0.35 : 0.18,
        })
          .on('click', () => focusLand(node))
          .addTo(layerGroup);
      }

      const marker = L.marker(node.pos, {
        icon: L.divIcon({
          className: 'lmp-marker',
          html: markerHtml(node, stage, { selected: isSelected, labelled }),
          iconSize: [0, 0],
        }),
        zIndexOffset: isSelected ? 1000 : 0,
        riseOnHover: true,
      });

      marker.bindTooltip(
        `<div class="lmp-tip">
           <div class="lmp-tip-title">${landCode(node)} · ${esc(node.farmer_name || 'Unknown farmer')}</div>
           <div>${esc([node.village, node.mandal].filter(Boolean).join(', '))}</div>
           <div>${esc(areaText(node))} · <span style="color:${stage.color};font-weight:700">${stage.label}</span></div>
         </div>`,
        { direction: 'top', offset: [0, labelled ? -16 : -8], opacity: 1, className: 'lmp-tooltip' }
      );
      marker.on('click', () => focusLand(node));
      marker.addTo(layerGroup);
    });
  }, [isReady, layerGroupRef, visible, selectedId, labelled, showBoundaries, focusLand]);

  /* ── UI helpers ─────────────────────────────────────────────── */

  const toggleStage = (key) =>
    setHiddenStages((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  const legendStages = STAGES.filter((s) => stageCounts[s.key]);
  const coord = selected ? COORD_SOURCES[selected.coord_source] : null;
  const addedOn = selected?.created_at ? new Date(selected.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null;

  return (
    <div className="land-map-page">
      <div className="lmp-header">
        <span className="lmp-header-title">Click any land pin to inspect the parcel and its verification stage</span>
        <div className="lmp-legend">
          {legendStages.map((s) => (
            <button
              key={s.key}
              type="button"
              className={`lmp-legend-chip${hiddenStages.includes(s.key) ? ' is-off' : ''}`}
              onClick={() => toggleStage(s.key)}
              title={hiddenStages.includes(s.key) ? 'Show on map' : 'Hide from map'}
            >
              <span className="lmp-swatch" style={{ background: s.color }} />
              {s.label}
              <span className="lmp-legend-count">{stageCounts[s.key]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="lmp-body">
        <div className={`lmp-map-card${isFullscreen ? ' is-fullscreen' : ''}`}>
          <div ref={containerRef} className="lmp-map" />

          {/* Search */}
          <div className="lmp-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              value={search}
              placeholder="Search land code, farmer, phone, village…"
              onChange={(e) => {
                setSearch(e.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)}
            />
            {searchOpen && search.trim() && (
              <div className="lmp-search-results">
                {searchResults.length === 0 && <div className="lmp-search-empty">No matching land</div>}
                {searchResults.map((n) => {
                  const stage = stageOf(n);
                  const onMap = placed.some((p) => String(p.id) === String(n.id));
                  return (
                    <button key={n.id} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => focusLand(n)}>
                      <span className="lmp-swatch" style={{ background: stage.color }} />
                      <span className="lmp-result-main">
                        <b>{landCode(n)}</b> · {n.farmer_name || 'Unknown farmer'}
                        <small>{[n.village, n.mandal].filter(Boolean).join(', ')}{!onMap && ' · not on map'}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Summary */}
          <div className="lmp-summary">
            <b>{visible.length}</b> of {nodes.length} lands on map
            {unplacedCount > 0 && <span> · {unplacedCount} without GPS</span>}
          </div>

          {/* Controls */}
          <div className="lmp-controls">
            <div className="lmp-segment">
              <button type="button" className={tileMode === 'STREET' ? 'active' : ''} onClick={() => setTileMode('STREET')}>Map</button>
              <button type="button" className={tileMode === 'SATELLITE' ? 'active' : ''} onClick={() => setTileMode('SATELLITE')}>Satellite</button>
            </div>
            <button
              type="button"
              className={`lmp-icon-btn${showBoundaries ? ' active' : ''}`}
              onClick={() => setShowBoundaries((v) => !v)}
              title={showBoundaries ? 'Hide surveyed boundaries' : 'Show surveyed boundaries'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="12 2 22 8.5 18 21 6 21 2 8.5 12 2" />
              </svg>
            </button>
            <button
              type="button"
              className="lmp-icon-btn"
              onClick={() => fitBounds(visible.map((n) => ({ lat: n.pos[0], lng: n.pos[1] })), { padding: [50, 50], maxZoom: 14 })}
              title="Fit all lands"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 9V5a2 2 0 0 1 2-2h4M15 3h4a2 2 0 0 1 2 2v4M21 15v4a2 2 0 0 1-2 2h-4M9 21H5a2 2 0 0 1-2-2v-4" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
            <button type="button" className="lmp-icon-btn" onClick={load} title="Reload">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
            </button>
            <button
              type="button"
              className="lmp-icon-btn"
              onClick={() => setIsFullscreen((v) => !v)}
              title={isFullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {isFullscreen ? (
                  <path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3" />
                ) : (
                  <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3" />
                )}
              </svg>
            </button>
          </div>

          {loading && <div className="lmp-overlay">Loading lands…</div>}
          {!loading && error && (
            <div className="lmp-overlay is-error">
              {error}
              <button type="button" onClick={load}>Retry</button>
            </div>
          )}
          {!loading && !error && nodes.length > 0 && placed.length === 0 && (
            <div className="lmp-overlay">None of the {nodes.length} lands have a GPS location yet.</div>
          )}

          <div className="lmp-footer">
            <span className="lmp-key"><span className="lmp-key-dot" /> Exact GPS</span>
            <span className="lmp-key"><span className="lmp-key-dot is-approx" /> Approximate (village centre)</span>
            <span className="lmp-hint">Drag to pan · scroll to zoom · labels appear when zoomed in</span>
          </div>
        </div>

        <aside className="lmp-panel">
          {!selected ? (
            <div className="lmp-panel-empty">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              <p>Select any land pin on the map to see its farmer, area, value and verification progress.</p>

              {nodes.length > 0 && (
                <div className="lmp-breakdown">
                  <div className="lmp-section-title">Lands by stage</div>
                  {legendStages.map((s) => (
                    <div key={s.key} className="lmp-breakdown-row">
                      <span className="lmp-swatch" style={{ background: s.color }} />
                      <span className="lmp-breakdown-label">{s.label}</span>
                      <span className="lmp-breakdown-bar">
                        <span style={{ width: `${(stageCounts[s.key] / nodes.length) * 100}%`, background: s.color }} />
                      </span>
                      <b>{stageCounts[s.key]}</b>
                    </div>
                  ))}
                </div>
              )}
              {isFallback && (
                <div className="lmp-note">
                  This server does not expose <code>/land/map-nodes</code> yet, so verification stages and trainee lands are not shown.
                </div>
              )}
            </div>
          ) : (
            <div className="lmp-detail">
              <div className="lmp-detail-head">
                <div>
                  <div className="lmp-detail-code">{landCode(selected)}</div>
                  <span className="lmp-stage-badge" style={{ '--pin': stageOf(selected).color }}>
                    {stageOf(selected).label}
                  </span>
                </div>
                <button type="button" className="lmp-close" onClick={() => setSelectedId(null)} aria-label="Close">×</button>
              </div>

              <div className="lmp-section">
                <div className="lmp-section-title">Farmer</div>
                <div className="lmp-farmer">{selected.farmer_name || 'Unknown farmer'}</div>
                {selected.farmer_phone && (
                  <a className="lmp-phone" href={`tel:${selected.farmer_phone}`}>{selected.farmer_phone}</a>
                )}
              </div>

              <div className="lmp-stats">
                <div>
                  <span>Area</span>
                  <b>{areaText(selected)}</b>
                </div>
                <div>
                  <span>Price / acre</span>
                  <b>{Number(toLakhs(selected.price_per_acres)) ? formatLakhs(toLakhs(selected.price_per_acres)) : '—'}</b>
                </div>
                <div>
                  <span>Total value</span>
                  <b>{valueLakhs(selected) ? formatLakhs(valueLakhs(selected)) : '—'}</b>
                </div>
              </div>

              <div className="lmp-section">
                <div className="lmp-section-title">Location</div>
                <dl className="lmp-dl">
                  <dt>Village</dt><dd>{selected.village || '—'}</dd>
                  <dt>Mandal</dt><dd>{selected.mandal || '—'}</dd>
                  <dt>District</dt><dd>{selected.district || '—'}</dd>
                  <dt>State</dt><dd>{selected.state || '—'}</dd>
                  <dt>Pin</dt>
                  <dd>
                    {coord && selectedPlaced
                      ? <>{selected.latitude.toFixed?.(5) ?? selected.latitude}, {selected.longitude.toFixed?.(5) ?? selected.longitude}<small className={coord.exact ? '' : 'is-approx'}>{coord.label}</small></>
                      : <span className="lmp-muted">No GPS recorded</span>}
                  </dd>
                </dl>
              </div>

              {selected.stage !== 'unknown' && (
                <div className="lmp-section">
                  <div className="lmp-section-title">Verification</div>
                  <ol className="lmp-steps">
                    {STEPS.map((step) => {
                      const done = selected[step.key] === 'complete';
                      return (
                        <li key={step.key} className={done ? 'is-done' : ''}>
                          <span className="lmp-step-mark">{done ? '✓' : ''}</span>
                          {step.label}
                          <small>{done ? 'Complete' : selected[step.key] || 'Pending'}</small>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {(selected.created_by_name || addedOn) && (
                <div className="lmp-added">
                  Added{selected.created_by_name && <> by <b>{selected.created_by_name}</b></>}{addedOn && <> on {addedOn}</>}
                </div>
              )}

              <div className="lmp-actions">
                <button type="button" className="lmp-btn-primary" onClick={() => setViewing(selected.id)}>View full details</button>
                {selectedPlaced && (
                  <a
                    className="lmp-btn-secondary"
                    href={`https://www.google.com/maps?q=${selected.latitude},${selected.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in Google Maps
                  </a>
                )}
              </div>
            </div>
          )}
        </aside>
      </div>

      {viewing && <LandDetailModal landId={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

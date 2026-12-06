/** HTML markers instead of symbol layers: labels need no glyphs and work offline. */
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Marker, type Map as MapLibreMap, type PositionAnchor } from 'maplibre-gl';
import type { LonLat } from '../engine/types';

interface HtmlMarkerProps {
  map: MapLibreMap;
  lngLat: LonLat;
  className?: string;
  anchor?: PositionAnchor;
  rotation?: number;
  children: ReactNode;
}

export function HtmlMarker({ map, lngLat, className, anchor = 'center', rotation, children }: HtmlMarkerProps) {
  const [element] = useState(() => document.createElement('div'));
  const [marker] = useState(
    () =>
      new Marker({ element, anchor, rotationAlignment: rotation === undefined ? 'viewport' : 'map' }).setLngLat(
        lngLat,
      ),
  );

  useEffect(() => {
    marker.addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, marker]);

  const [lon, lat] = lngLat;
  useEffect(() => {
    marker.setLngLat([lon, lat]);
  }, [marker, lon, lat]);

  useEffect(() => {
    if (rotation !== undefined) marker.setRotation(rotation);
  }, [marker, rotation]);

  // MapLibre owns the element's classes (positioning); ours go on an inner wrapper.
  return createPortal(<div className={['map-marker', className].filter(Boolean).join(' ')}>{children}</div>, element);
}

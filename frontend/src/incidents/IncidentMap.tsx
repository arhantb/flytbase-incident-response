import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import type { IncidentPoint } from '@cockpit/protocol';
import { tuneScene, viewerOptions } from '../components/CesiumMap';

export type MapItem = {
  id: string;
  label: string;
  points: IncidentPoint[];
  kind: 'point' | 'line' | 'area';
  color: string;
};

export function IncidentMap({ center, items, onPick }: { center: IncidentPoint; items: MapItem[]; onPick: (point: IncidentPoint) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<Cesium.Viewer>();
  const pick = useRef(onPick);
  pick.current = onPick;
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!host.current) return;
    let instance: Cesium.Viewer;
    try {
      instance = new Cesium.Viewer(host.current, viewerOptions(import.meta.env.VITE_INCIDENT_IMAGERY !== 'off'));
    } catch {
      setUnavailable(true);
      return;
    }
    viewer.current = instance;
    tuneScene(instance);
    instance.scene.globe.baseColor = Cesium.Color.fromCssColorString('#23384a');
    const controller = instance.scene.screenSpaceCameraController;
    controller.enableTilt = false;
    const handler = new Cesium.ScreenSpaceEventHandler(instance.scene.canvas);
    handler.setInputAction(({ position }: { position: Cesium.Cartesian2 }) => {
      const ray = instance.camera.getPickRay(position);
      const picked = ray && instance.scene.globe.pick(ray, instance.scene);
      if (!picked) return;
      const degrees = Cesium.Cartographic.fromCartesian(picked);
      pick.current({ latitude: Cesium.Math.toDegrees(degrees.latitude), longitude: Cesium.Math.toDegrees(degrees.longitude) });
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    return () => {
      handler.destroy();
      instance.destroy();
      viewer.current = undefined;
    };
  }, []);

  useEffect(() => {
    const instance = viewer.current;
    if (!instance) return;
    instance.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(center.longitude, center.latitude, 1150) });
    instance.scene.requestRender();
  }, [center.latitude, center.longitude]);

  useEffect(() => {
    const instance = viewer.current;
    if (!instance) return;
    const entities = instance.entities;
    const ids = new Set(items.map(item => item.id));
    entities.suspendEvents();
    try {
      for (const entity of [...entities.values]) if (!ids.has(entity.id)) entities.remove(entity);
      for (const item of items) {
        const positions = item.points.map(point => Cesium.Cartesian3.fromDegrees(point.longitude, point.latitude, 3));
        if (!positions.length) continue;
        const color = Cesium.Color.fromCssColorString(item.color);
        const entity = entities.getOrCreateEntity(item.id);
        entity.position = new Cesium.ConstantPositionProperty(positions[0]);
        entity.point = item.kind === 'point' ? new Cesium.PointGraphics({
          pixelSize: 13, color, outlineColor: Cesium.Color.BLACK, outlineWidth: 2, disableDepthTestDistance: Infinity,
        }) : undefined;
        entity.label = new Cesium.LabelGraphics({
          text: item.label, font: '13px sans-serif', fillColor: Cesium.Color.WHITE, showBackground: true,
          pixelOffset: new Cesium.Cartesian2(0, -19), disableDepthTestDistance: Infinity,
        });
        entity.polyline = item.kind === 'line' ? new Cesium.PolylineGraphics({
          positions, width: 4, material: color,
        }) : undefined;
        entity.polygon = item.kind === 'area' ? new Cesium.PolygonGraphics({
          hierarchy: new Cesium.PolygonHierarchy(positions), material: color.withAlpha(0.4), height: 3,
        }) : undefined;
      }
    } finally {
      entities.resumeEvents();
    }
    instance.scene.requestRender();
  }, [items]);

  return <div className="incident-map" aria-label="Shared incident map" role="region">
    <div ref={host} className="incident-map-canvas" />
    {unavailable && <p>Map rendering is unavailable. Coordinates remain available below.</p>}
  </div>;
}

"use client";

import { type ComponentProps, type ComponentType, useMemo, useRef } from "react";
import GlobeRenderer, { type GlobeMethods } from "react-globe.gl";
import { Color, MeshPhongMaterial } from "three";

// The library documents this option but omits it from its TypeScript props.
type GlobeProps = ComponentProps<typeof GlobeRenderer> & {
  animateIn?: boolean;
};
const Globe: ComponentType<GlobeProps> = GlobeRenderer;

interface GlobePoint {
  name: string;
  locationName: string | null;
  country: string | null;
  lat: number;
  lng: number;
}

interface InteractiveGlobeProps {
  width: number;
  height: number;
  countries: object[];
  teams: GlobePoint[];
  enableZoom: boolean;
  enablePinHover: boolean;
  enablePinClick: boolean;
  onHoverTeam: (team: GlobePoint | null) => void;
  onPointClick: (team: GlobePoint) => void;
  onReady: () => void;
}

export function InteractiveGlobe({
  width,
  height,
  countries,
  teams,
  enableZoom,
  enablePinHover,
  enablePinClick,
  onHoverTeam,
  onPointClick,
  onReady,
}: InteractiveGlobeProps) {
  const globeRef = useRef<GlobeMethods | undefined>(undefined);

  const globeMaterial = useMemo(
    () =>
      new MeshPhongMaterial({
        color: new Color("#c2ffc5"),
        emissive: new Color("#c2ffc5"),
        emissiveIntensity: 0.15,
      }),
    [],
  );

  function handleGlobeReady() {
    // The globe can signal readiness before React assigns its imperative ref.
    requestAnimationFrame(() => {
      const globe = globeRef.current;
      if (!globe) return;

      const controls = globe.controls();
      controls.autoRotate = false;
      controls.enableZoom = enableZoom;
      controls.minDistance = 200;
      controls.maxDistance = 500;
      globe.pointOfView({ lat: 18, lng: 0, altitude: 1.9 });
      onReady();
    });
  }

  return (
    <Globe
      ref={globeRef}
      width={width}
      height={height}
      animateIn={false}
      backgroundColor="rgba(0,0,0,0)"
      globeImageUrl=""
      globeMaterial={globeMaterial}
      showGlobe={true}
      showAtmosphere={true}
      atmosphereColor="rgba(134, 239, 172, 0.5)"
      atmosphereAltitude={0.12}
      polygonsData={countries}
      polygonsTransitionDuration={0}
      polygonCapColor={() => "rgba(34, 197, 94, 0.95)"}
      polygonSideColor={() => "rgba(22, 163, 74, 0.4)"}
      polygonStrokeColor={() => "rgba(255, 255, 255, 0.3)"}
      polygonAltitude={0.006}
      labelsData={teams}
      labelsTransitionDuration={0}
      labelLat={(d) => (d as GlobePoint).lat}
      labelLng={(d) => (d as GlobePoint).lng}
      labelText={() => ""}
      labelSize={0}
      labelDotRadius={0.4}
      labelColor={() => "#ffffff"}
      labelResolution={2}
      labelAltitude={0.01}
      onLabelHover={(label) =>
        enablePinHover && onHoverTeam(label as GlobePoint | null)
      }
      onLabelClick={(label) =>
        enablePinClick && onPointClick(label as GlobePoint)
      }
      onGlobeReady={handleGlobeReady}
    />
  );
}

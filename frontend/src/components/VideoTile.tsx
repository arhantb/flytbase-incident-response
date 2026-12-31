import { useEffect, useRef, useState } from 'react';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { playWhep, type WhepState } from './whep';

export function VideoTile() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const video = useTelemetryStore((s) => (droneId ? s.data[droneId]?.video : undefined));
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLCanvasElement>(null);
  const [playback, setPlayback] = useState<{ url: string; state: WhepState }>();

  const enabled = video?.enabled === true && !!video.url;
  const url = enabled ? video.url : undefined;
  const state = playback?.url === url ? playback?.state ?? 'connecting' : 'connecting';

  useEffect(() => {
    const el = videoRef.current;
    const frame = frameRef.current;
    if (!url || !el || !frame) return;
    return playWhep(url, el, frame, (state) => setPlayback({ url, state }));
  }, [url]);

  const label = !enabled ? 'off' : state === 'playing' ? 'live' : state;

  return (
    <div className="video-tile">
      <div className="video-header">
        <span>FPV {device?.name ? `· ${device.name}` : ''}</span>
        <span className={`muted video-state video-state-${label}`} data-testid={TESTIDS.videoState}>
          {label}
        </span>
      </div>
      {url ? (
        <div className="video-surface" key={url}>
          <video
            data-testid={TESTIDS.videoPlayer}
            data-state={state}
            ref={videoRef}
            autoPlay
            muted
            playsInline
            className="video-player"
          />
          <canvas
            ref={frameRef}
            className="video-freeze-frame"
            width={640}
            height={360}
            hidden={state !== 'reconnecting'}
            aria-hidden="true"
          />
        </div>
      ) : (
        <div className="video-placeholder" data-testid={TESTIDS.videoPlayer} data-state="off">
          Video off
        </div>
      )}
    </div>
  );
}

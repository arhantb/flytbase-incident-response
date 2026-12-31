export type WhepState = 'connecting' | 'playing' | 'reconnecting';

const RETRY_MS = 1500;
const STALL_MS = 4000;
const SNAPSHOT_MS = 150;

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 3000): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

async function openSession(url: string, onTrack: (stream: MediaStream) => void): Promise<{ pc: RTCPeerConnection; release: () => void }> {
  const pc = new RTCPeerConnection({ iceServers: [] });
  try {
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e) => onTrack(e.streams[0] ?? new MediaStream([e.track]));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/sdp' },
      body: pc.localDescription?.sdp ?? offer.sdp,
    });
    if (!res.ok) throw new Error(`WHEP ${res.status}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    const resource = res.headers.get('location');
    return {
      pc,
      release: () => {
        if (url.startsWith('/api/incidents/') && resource?.startsWith('/api/incidents/')) {
          void fetch(resource, { method: 'DELETE', keepalive: true }).catch(() => undefined);
        }
      },
    };
  } catch (error) {
    pc.close();
    throw error;
  }
}

/**
 * Plays a WHEP stream and keeps it alive: any failure (path missing, peer
 * connection dropped, frames stalled) triggers a reconnect after a short pause,
 * forever, until the returned cleanup runs. That is what makes video faults
 * injected from the dashboard recover on their own.
 */
export function playWhep(url: string, video: HTMLVideoElement, frame: HTMLCanvasElement, onState: (s: WhepState) => void,
  onFramePresented?: (now: number, mediaTime: number) => void): () => void {
  let pc: RTCPeerConnection | null = null;
  let release: (() => void) | undefined;
  let cancelled = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setInterval> | null = null;
  let frameRequest: number | null = null;
  let first = true;
  const snapshot = frame.getContext('2d');

  const closePc = () => {
    if (stallTimer) clearInterval(stallTimer);
    stallTimer = null;
    if (frameRequest !== null) video.cancelVideoFrameCallback(frameRequest);
    frameRequest = null;
    pc?.close();
    pc = null;
    release?.();
    release = undefined;
  };

  const scheduleRetry = () => {
    if (cancelled || retryTimer) return;
    closePc();
    onState('reconnecting');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, RETRY_MS);
  };

  const watchFrames = () => {
    let lastMediaTime = 0;
    let lastProgress = performance.now();
    let lastSnapshot = -Infinity;
    const onFrame = (now: number, mediaTime: number) => {
      // A stopped WebRTC track can report a black frame with its timestamp reset.
      if (mediaTime <= lastMediaTime) return;
      lastMediaTime = mediaTime;
      lastProgress = now;
      onFramePresented?.(now, mediaTime);
      if (now - lastSnapshot >= SNAPSHOT_MS) {
        snapshot?.drawImage(video, 0, 0, frame.width, frame.height);
        if (lastSnapshot === -Infinity) onState('playing');
        lastSnapshot = now;
      }
    };
    const observe = (now: number, metadata: VideoFrameCallbackMetadata) => {
      onFrame(now, metadata.mediaTime);
      frameRequest = video.requestVideoFrameCallback(observe);
    };
    const observeFrames = typeof video.requestVideoFrameCallback === 'function';
    if (observeFrames) frameRequest = video.requestVideoFrameCallback(observe);
    stallTimer = setInterval(() => {
      const now = performance.now();
      if (!observeFrames && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) onFrame(now, video.currentTime);
      if (now - lastProgress > STALL_MS) scheduleRetry();
    }, 1000);
  };

  const connect = async () => {
    if (cancelled) return;
    onState(first ? 'connecting' : 'reconnecting');
    first = false;
    try {
      const next = await openSession(url, (stream) => {
        if (cancelled) return;
        video.srcObject = stream;
        void video.play().catch(() => undefined);
        watchFrames();
      });
      if (cancelled) {
        next.pc.close();
        next.release();
        return;
      }
      pc = next.pc;
      release = next.release;
      pc.onconnectionstatechange = () => {
        if (pc && ['failed', 'disconnected', 'closed'].includes(pc.connectionState)) scheduleRetry();
      };
    } catch {
      scheduleRetry();
    }
  };

  void connect();

  return () => {
    cancelled = true;
    if (retryTimer) clearTimeout(retryTimer);
    closePc();
    video.srcObject = null;
  };
}

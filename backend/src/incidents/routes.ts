import { randomUUID } from 'node:crypto';
import { Router, text, json, type Request, type Response, type RequestHandler } from 'express';
import type { Server } from 'socket.io';
import type { DeviceInfo } from '@cockpit/protocol';
import { digest, IncidentError, IncidentService } from './service.js';

function cookie(header: string | undefined, id: string): string | undefined {
  return header?.split(/;\s*/).find(value => value.startsWith(`incident_${id}=`))?.split('=')[1];
}

function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  return !origin || (Boolean(host) && (origin === `http://${host}` || origin === `https://${host}`));
}

export function incidentRoutes(options: {
  service: IncidentService;
  io: Server;
  ownerKey: string;
  devices: () => Promise<DeviceInfo[]>;
  mediaUrl: string;
}) {
  const { service, io, ownerKey, devices } = options;
  const router = Router();
  const namespace = io.of('/incidents');
  const peers = new Map<string, { incident: string; member: string; upstream: string }>();
  const sendCookie = (req: Request, res: Response, id: string, credential: string) =>
    res.cookie(`incident_${id}`, credential, { path: '/', httpOnly: true, sameSite: 'strict', secure: req.secure });
  const member = (req: Request, live = false) => service.authenticate(req.params.id, cookie(req.headers.cookie, req.params.id), live);
  const handle = (handler: (req: Request, res: Response) => unknown): RequestHandler =>
    (req, res) => {
      void Promise.resolve().then(() => handler(req, res)).catch(error => {
        if (res.headersSent) return;
        const status = error instanceof IncidentError ? error.status : 500;
        if (status === 500) console.error('[incidents]', error);
        res.status(status).json({ error: status === 500 ? 'Incident service error' : error.message });
      });
    };

  const revokePeer = async (peer: { upstream: string }) => {
    try {
      const reply = await fetch(peer.upstream, { method: 'DELETE', signal: AbortSignal.timeout(4000) });
      return reply.ok || reply.status === 404 || reply.status === 410;
    } catch {
      return false;
    }
  };

  const state = (socket: (typeof namespace.sockets extends Map<string, infer T> ? T : never)) => {
    const { id, token } = socket.data as { id: string; token: string };
    try {
      const view = service.view(id, service.authenticate(id, token));
      socket.emit('snapshot', view);
      if (view.closedAt) socket.disconnect();
    } catch {
      socket.emit('access-ended');
      socket.disconnect();
    }
  };

  service.onChange = id => {
    for (const socket of namespace.sockets.values()) if (socket.data.id === id) state(socket);
  };
  service.onRevoke = (id, actor) => {
    for (const [key, peer] of peers) if (peer.incident === id && (!actor || peer.member === actor)) {
      void revokePeer(peer).then(ok => {
        if (ok) peers.delete(key);
        else console.warn('[incidents] media teardown failed', id);
      });
    }
  };
  namespace.use((socket, next) => {
    try {
      if (!sameOrigin(socket.handshake.headers.origin, socket.handshake.headers.host)) {
        throw new IncidentError(403, 'Cross-origin incident access denied');
      }
      const id = String(socket.handshake.auth?.incident ?? '');
      const token = cookie(socket.handshake.headers.cookie, id);
      const actor = service.authenticate(id, token, true);
      socket.data = { id, token, actor };
      next();
    } catch (error) {
      next(new Error((error as Error).message));
    }
  });
  namespace.on('connection', socket => {
    const { id, actor } = socket.data;
    service.presence(id, actor, true);
    state(socket);
    socket.on('disconnect', () => service.presence(id, actor, false));
  });

  // Telemetry has a replaceable, scoped projection. Durable actions notify immediately.
  const updates = setInterval(() => {
    for (const socket of namespace.sockets.values()) {
      const { id, token } = socket.data;
      try {
        const view = service.view(id, service.authenticate(id, token, true));
        socket.volatile.emit('telemetry', { drones: view.drones, sourceConnected: view.sourceConnected, now: view.now });
      } catch { state(socket); }
    }
  }, 500);
  updates.unref();

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!sameOrigin(req.get('origin'), req.get('host'))) {
      res.status(403).json({ error: 'Cross-origin incident access denied' });
      return;
    }
    next();
  });

  router.post('/:id/video/:drone/whep', text({ type: 'application/sdp', limit: '48kb' }), handle(async (req, res) => {
    const { id, drone } = req.params;
    const actor = member(req, true);
    if (!service.eligible(id, actor, drone)) throw new IncidentError(404, 'Drone not available');
    if (typeof req.body !== 'string') throw new IncidentError(415, 'Expected a WHEP offer');
    const base = new URL(options.mediaUrl);
    const reply = await fetch(new URL(`/${encodeURIComponent(drone)}/whep`, base), {
      method: 'POST', headers: { 'content-type': 'application/sdp' }, body: req.body, signal: AbortSignal.timeout(8000),
    }).catch(() => { throw new IncidentError(502, 'Video source unavailable'); });
    if (!reply.ok) { res.status(reply.status).end(); return; }
    const location = reply.headers.get('location');
    if (!location) throw new IncidentError(502, 'Video server did not return a session');
    const upstream = new URL(location, base);
    if (upstream.origin !== base.origin) throw new IncidentError(502, 'Invalid video session');
    const peer = { incident: id, member: actor.id, upstream: upstream.href };
    const answer = await reply.text();
    if (!service.eligible(id, actor, drone)) {
      await revokePeer(peer);
      throw new IncidentError(410, 'Live access ended');
    }
    const handle = randomUUID();
    peers.set(handle, peer);
    res.setHeader('Location', `/api/incidents/${id}/media/${handle}`);
    res.status(201).type('application/sdp').send(answer);
  }));
  router.delete('/:id/media/:handle', handle(async (req, res) => {
    const actor = member(req, true);
    const peer = peers.get(req.params.handle);
    if (!peer || peer.incident !== req.params.id || peer.member !== actor.id) throw new IncidentError(404, 'Video session not found');
    if (!(await revokePeer(peer))) throw new IncidentError(502, 'Could not terminate video session');
    peers.delete(req.params.handle);
    res.sendStatus(204);
  }));

  router.use(json({ limit: '320kb' }));
  router.get('/catalog', handle(async (req, res) => {
    if (!ownerKey || digest(req.get('x-owner-key') ?? '') !== digest(ownerKey)) throw new IncidentError(403, 'Operator key required');
    res.json((await devices()).filter(device => device.type === 'drone'));
  }));
  router.post('/', handle(async (req, res) => {
    if (!ownerKey || digest(req.get('x-owner-key') ?? '') !== digest(ownerKey)) throw new IncidentError(403, 'Operator key required');
    const id = service.create(req.body ?? {}, await devices());
    sendCookie(req, res, id, req.body.credential);
    res.status(201).json({ id });
  }));
  router.get('/:id', handle((req, res) => res.json(service.view(req.params.id, member(req)))));
  router.post('/:id/join', handle((req, res) => {
    const id = req.params.id;
    const credential = service.join(id, req.body ?? {}, cookie(req.headers.cookie, id));
    sendCookie(req, res, id, credential);
    res.json({ id });
  }));
  router.post('/:id/invite', handle((req, res) => {
    const token = service.invite(req.params.id, member(req, true), req.body?.role === 'reviewer' ? 'reviewer' : 'guest');
    res.json({ token });
  }));
  router.post('/:id/actions', handle((req, res) => {
    service.act(req.params.id, member(req), req.body ?? {});
    if (req.body.action === 'leave') res.clearCookie(`incident_${req.params.id}`, { path: '/' });
    res.json({ ok: true });
  }));
  return router;
}

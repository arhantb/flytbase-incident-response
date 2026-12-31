import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DeviceInfo, IncidentDrone, IncidentEvent, IncidentFeature, IncidentMessage, IncidentPerson, IncidentPoint, IncidentRole, IncidentView, PublishMessage } from '@cockpit/protocol';
import { parseTopic } from '@cockpit/protocol';
import { IncidentJournal } from './journal.js';

type Member = IncidentPerson & { credential: string; connected: number; organisation?: string };
type Invite = { digest: string; role: 'guest' | 'reviewer'; expires: number };
type Incident = {
  id: string;
  title: string;
  center: IncidentPoint;
  openedAt: number;
  closedAt?: number;
  owner: string;
  droneIds: string[];
  people: Map<string, Member>;
  features: Map<string, IncidentFeature>;
  messages: Map<string, IncidentMessage>;
  invites: Map<string, Invite>;
  history: Array<IncidentEvent & { audience?: string[] }>;
  operations: Set<string>;
};
type Change =
  | { type: 'create'; title: string; center: IncidentPoint; droneIds: string[]; member: Member }
  | { type: 'join'; member: Member }
  | { type: 'invite'; invite: Invite }
  | { type: 'leave' | 'close' }
  | { type: 'presence'; connected: boolean }
  | { type: 'locate'; location: NonNullable<IncidentPerson['location']> }
  | { type: 'center'; center: IncidentPoint }
  | { type: 'feature'; feature: IncidentFeature }
  | { type: 'message'; message: IncidentMessage }
  | { type: 'receipt'; messageId: string; acknowledge: boolean }
  | { type: 'source' };
type RecordEntry = { id: string; event: IncidentEvent; change: Change; op?: string; audience?: string[] };

export class IncidentError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export const capability = () => randomBytes(32).toString('base64url');

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) throw new IncidentError(400, 'Enter a valid value');
  return value.trim();
}

function point(value: unknown): IncidentPoint {
  const p = value as IncidentPoint | undefined;
  if (!p || !Number.isFinite(p.latitude) || Math.abs(p.latitude) > 90 ||
    !Number.isFinite(p.longitude) || Math.abs(p.longitude) > 180) throw new IncidentError(400, 'Enter valid latitude and longitude');
  return { latitude: p.latitude, longitude: p.longitude };
}

function operation(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(value)) throw new IncidentError(400, 'Missing request identity');
  return value;
}

export class IncidentService {
  private readonly incidents = new Map<string, Incident>();
  private readonly creations = new Map<string, string>();
  private readonly drones = new Map<string, IncidentDrone>();
  private readonly pendingVideo = new Map<string, boolean>();
  private readonly journal: IncidentJournal<RecordEntry>;
  private sourceConnected = false;
  onChange: (id: string) => void = () => {};
  onRevoke: (id: string, member?: string) => void = () => {};

  constructor(path: string, private readonly orgId: string) {
    this.journal = new IncidentJournal(path);
    for (const record of this.journal.load()) this.apply(record);
    for (const incident of this.incidents.values()) {
      for (const member of incident.people.values()) {
        member.connected = 0;
        if (member.status === 'connected') member.status = 'disconnected';
      }
    }
  }

  private apply({ id, event, change, op, audience }: RecordEntry): void {
    if (change.type === 'create') {
      this.incidents.set(id, {
        id, title: change.title, center: change.center, droneIds: change.droneIds, owner: change.member.id,
        openedAt: event.at, people: new Map([[change.member.id, change.member]]), features: new Map(),
        messages: new Map(), invites: new Map(), history: [], operations: new Set(),
      });
      if (op) this.creations.set(op, id);
    }
    const incident = this.incidents.get(id);
    if (!incident || event.seq !== incident.history.length + 1) throw new Error('Invalid incident journal sequence');
    const actor = incident.people.get(event.actor);
    switch (change.type) {
      case 'join': incident.people.set(change.member.id, change.member); break;
      case 'invite': incident.invites.set(change.invite.role, change.invite); break;
      case 'leave': if (actor) actor.status = 'left'; break;
      case 'close': incident.closedAt = event.at; break;
      case 'presence': if (actor) actor.status = change.connected ? 'connected' : 'disconnected'; break;
      case 'locate': if (actor) actor.location = change.location; break;
      case 'center': incident.center = change.center; break;
      case 'feature': incident.features.set(change.feature.id, change.feature); break;
      case 'message': incident.messages.set(change.message.id, change.message); break;
      case 'receipt': {
        const message = incident.messages.get(change.messageId)!;
        const receipts = change.acknowledge ? message.acknowledged : message.delivered;
        if (!receipts.includes(event.actor)) receipts.push(event.actor);
        break;
      }
    }
    if (op) incident.operations.add(`${event.actor}:${op}`);
    incident.history.push({ ...event, audience });
  }

  private commit(id: string, actor: string, change: Change, kind: string, detail: string, options: { op?: string; audience?: string[]; location?: IncidentPoint } = {}): void {
    const event = { seq: (this.incidents.get(id)?.history.length ?? 0) + 1, at: Date.now(), actor, kind, detail, location: options.location };
    const record = { id, event, change, op: options.op, audience: options.audience };
    this.journal.append(record);
    this.apply(record);
  }

  private get(id: string): Incident {
    const incident = this.incidents.get(id);
    if (!incident) throw new IncidentError(404, 'Incident not found');
    return incident;
  }

  private newMember(name: unknown, role: IncidentRole, credential: string, organisation?: unknown): Member {
    return {
      id: randomUUID(), name: text(name, 80), role, status: 'disconnected', connected: 0,
      credential: digest(credential),
      organisation: typeof organisation === 'string' ? organisation.trim().slice(0, 100) : undefined,
    };
  }

  create(body: Record<string, unknown>, available: DeviceInfo[]): string {
    const op = operation(body.op);
    const credential = operation(body.credential);
    const existing = this.creations.get(op);
    if (existing) {
      this.authenticate(existing, credential);
      return existing;
    }
    const id = randomUUID();
    const owner = this.newMember(body.name, 'owner', credential);
    const title = text(body.title, 120);
    const center = point(body.center);
    const catalog = available.filter(device => device.type === 'drone').map(device => device.id);
    const droneIds = Array.isArray(body.droneIds) ? catalog.filter(drone => (body.droneIds as unknown[]).includes(drone)) : catalog;
    this.commit(id, owner.id, { type: 'create', title, center, droneIds, member: owner }, 'Opened', title, { op, location: center });
    return id;
  }

  authenticate(id: string, token?: string, live = false): Member {
    const incident = this.get(id);
    const review = incident.invites.get('reviewer');
    if (!live && incident.closedAt && token && review && review.expires > Date.now() && review.digest === digest(token)) {
      return { id: `review:${id}`, name: 'Reviewer', role: 'reviewer', status: 'disconnected', connected: 0, credential: review.digest };
    }
    const member = token && [...incident.people.values()].find(candidate => candidate.credential === digest(token));
    if (!member || member.status === 'left') throw new IncidentError(403, 'Access denied');
    if (incident.closedAt && member.role === 'guest') throw new IncidentError(410, 'Incident closed');
    if (live && (incident.closedAt || member.role === 'reviewer')) throw new IncidentError(403, 'Live access is unavailable');
    return member;
  }

  invite(id: string, owner: Member, role: 'guest' | 'reviewer'): string {
    const incident = this.get(id);
    if (owner.role !== 'owner' || incident.closedAt) throw new IncidentError(403, 'Only the owner can invite while the incident is open');
    const secret = capability();
    this.commit(id, owner.id, { type: 'invite', invite: { digest: digest(secret), role, expires: Date.now() + 86_400_000 } },
      'Invitation created', role, { audience: [owner.id] });
    this.onChange(id);
    return secret;
  }

  join(id: string, body: Record<string, unknown>, session?: string): string {
    const incident = this.get(id);
    const credential = operation(body.credential);
    const known = [...incident.people.values()].find(member => member.credential === digest(session ?? credential));
    if (known && known.status !== 'left') {
      this.authenticate(id, session ?? credential);
      return session ?? credential;
    }
    const token = text(body.invite, 128);
    const invite = [...incident.invites.values()].find(candidate => candidate.digest === digest(token) && candidate.expires > Date.now());
    if (!invite) throw new IncidentError(403, 'Invitation is invalid or expired');
    if (incident.closedAt && invite.role === 'guest') throw new IncidentError(410, 'Incident closed');
    if (!incident.closedAt && invite.role === 'reviewer') throw new IncidentError(409, 'Review opens after the incident closes');
    if (invite.role === 'reviewer') return token;
    if (known) throw new IncidentError(409, 'Start a new join after leaving');
    const member = this.newMember(body.name, invite.role, credential, body.organisation);
    this.commit(id, member.id, { type: 'join', member }, 'Joined', member.name);
    this.onChange(id);
    return credential;
  }

  eligible(id: string, member: Member, droneId: string): boolean {
    const incident = this.get(id);
    return !incident.closedAt && member.role !== 'reviewer' && member.status !== 'left' && incident.droneIds.includes(droneId);
  }

  view(id: string, member: Member): IncidentView {
    const incident = this.get(id);
    const allowed = (audience?: string[]) => !audience || audience.includes(member.id) || member.role === 'reviewer';
    return {
      id, title: incident.title, center: incident.center, openedAt: incident.openedAt, closedAt: incident.closedAt, now: Date.now(),
      me: member.id, owner: incident.owner, role: member.role,
      people: [...incident.people.values()].filter(person => person.role !== 'reviewer' || person.id === member.id)
        .map(({ id, name, role, status, location }) => ({ id, name, role, status, location })),
      features: [...incident.features.values()],
      messages: [...incident.messages.values()].filter(message => allowed(message.recipients)),
      events: incident.history.filter(event => allowed(event.audience)).map(({ seq, at, actor, kind, detail, location }) => ({ seq, at, actor, kind, detail, location })),
      drones: incident.closedAt ? [] : incident.droneIds.flatMap(drone => {
        const data = this.drones.get(drone);
        return data ? [data] : [];
      }),
      sourceConnected: !incident.closedAt && this.sourceConnected,
    };
  }

  presence(id: string, member: Member, connected: boolean): void {
    if (this.get(id).closedAt || member.status === 'left' || member.role === 'reviewer') return;
    member.connected = Math.max(0, member.connected + (connected ? 1 : -1));
    const online = member.connected > 0;
    if ((member.status === 'connected') === online) return;
    this.commit(id, member.id, { type: 'presence', connected: online }, online ? 'Connected' : 'Disconnected', member.name);
    this.onChange(id);
  }

  act(id: string, actor: Member, body: Record<string, unknown>): void {
    const incident = this.get(id);
    if (actor.role === 'reviewer' || actor.status === 'left') throw new IncidentError(403, 'Read-only access');
    const op = operation(body.op);
    if (incident.operations.has(`${actor.id}:${op}`)) return;
    if (incident.closedAt) throw new IncidentError(409, 'Incident is closed and read-only');
    const record = (change: Change, kind: string, detail: string, audience?: string[], location?: IncidentPoint) =>
      this.commit(id, actor.id, change, kind, detail, { op, audience, location });
    switch (body.action) {
      case 'close':
        if (actor.role !== 'owner') throw new IncidentError(403, 'Only the owner can close the incident');
        record({ type: 'close' }, 'Closed', incident.title);
        this.onRevoke(id);
        break;
      case 'leave':
        if (actor.role === 'owner') throw new IncidentError(409, 'The owner can close the incident');
        record({ type: 'leave' }, 'Left', actor.name);
        this.onRevoke(id, actor.id);
        break;
      case 'locate': {
        const position = point(body.location);
        const prior = actor.location;
        const at = Date.now();
        const moved = !prior || prior.latitude !== position.latitude || prior.longitude !== position.longitude;
        const heading = prior && moved ? (Math.atan2(position.longitude - prior.longitude, position.latitude - prior.latitude) * 180 / Math.PI + 360) % 360 : prior?.heading;
        record({ type: 'locate', location: { ...position, at, movedAt: moved ? at : prior.movedAt, heading } }, 'Location updated', actor.name, undefined, position);
        break;
      }
      case 'center': {
        if (actor.role !== 'owner') throw new IncidentError(403, 'Only the owner can move the incident center');
        const center = point(body.location);
        record({ type: 'center', center }, 'Incident location changed', incident.title, undefined, center);
        break;
      }
      case 'feature': {
        const kind = body.kind;
        if (kind !== 'point' && kind !== 'line' && kind !== 'area') throw new IncidentError(400, 'Choose a feature type');
        const minimum = kind === 'point' ? 1 : kind === 'line' ? 2 : 3;
        if (!Array.isArray(body.points) || body.points.length < minimum || body.points.length > (kind === 'point' ? 1 : 100)) throw new IncidentError(400, 'Provide valid feature coordinates');
        const previous = typeof body.id === 'string' ? incident.features.get(body.id) : undefined;
        if (body.id && !previous) throw new IncidentError(404, 'Feature not found');
        if (previous && previous.revision !== body.revision) throw new IncidentError(409, 'Feature changed. Select it again to edit the current revision');
        const feature: IncidentFeature = { id: previous?.id ?? randomUUID(), title: text(body.title, 100), kind,
          points: body.points.map(point), revision: (previous?.revision ?? 0) + 1, author: actor.id };
        record({ type: 'feature', feature }, previous ? 'Feature revised' : 'Feature added', feature.title, undefined, feature.points[0]);
        break;
      }
      case 'message': {
        const targets = Array.isArray(body.recipients) ? [...new Set(body.recipients)] : [];
        if (targets.some(id => typeof id !== 'string' || !incident.people.has(id) || incident.people.get(id)!.role === 'reviewer')) throw new IncidentError(400, 'Invalid recipient');
        const recipients = targets.length ? [...new Set([...targets, actor.id])] as string[] : undefined;
        const feature = typeof body.featureId === 'string' ? incident.features.get(body.featureId) : undefined;
        const droneId = typeof body.droneId === 'string' && incident.droneIds.includes(body.droneId) ? body.droneId : undefined;
        const image = body.image;
        if (image !== undefined && (typeof image !== 'string' || image.length > 280_000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image))) {
          throw new IncidentError(400, 'Choose a PNG, JPEG or WebP image up to 200 KB');
        }
        const message: IncidentMessage = {
          id: randomUUID(), author: actor.id, text: text(body.text, 1500), recipients, urgent: body.urgent === true,
          at: Date.now(), delivered: [], acknowledged: [], featureId: feature?.id, featureRevision: feature?.revision,
          location: body.location ? point(body.location) : feature?.points[0] ?? (actor.location ? point(actor.location) : undefined),
          droneId, image,
        };
        record({ type: 'message', message }, message.urgent ? 'Urgent message' : 'Message shared', message.text, recipients, message.location);
        break;
      }
      case 'deliver':
      case 'acknowledge': {
        const message = typeof body.id === 'string' ? incident.messages.get(body.id) : undefined;
        if (!message || (message.recipients && !message.recipients.includes(actor.id)) || message.author === actor.id) throw new IncidentError(404, 'Message not found');
        const acknowledge = body.action === 'acknowledge';
        if ((acknowledge ? message.acknowledged : message.delivered).includes(actor.id)) return;
        record({ type: 'receipt', messageId: message.id, acknowledge }, acknowledge ? 'Acknowledged' : 'Delivered', message.text, message.recipients);
        break;
      }
      default: throw new IncidentError(400, 'Unknown incident action');
    }
    this.onChange(id);
  }

  setSource(connected: boolean): void {
    if (this.sourceConnected === connected) return;
    this.sourceConnected = connected;
    for (const incident of this.incidents.values()) if (!incident.closedAt) {
      this.commit(incident.id, 'simulator', { type: 'source' }, connected ? 'Simulator connected' : 'Simulator disconnected', 'Simulator');
      this.onChange(incident.id);
    }
  }

  sample(message: PublishMessage, sequence: number, sourceAt: number): void {
    if (message.topic === 'devices' && Array.isArray(message.payload)) {
      const entries = (message.payload as DeviceInfo[]).filter(device => device.type === 'drone');
      const ids = new Set(entries.map(device => device.id));
      for (const id of this.drones.keys()) if (!ids.has(id)) this.drones.delete(id);
      for (const device of entries) {
        const drone = this.drones.get(device.id);
        if (drone) drone.name = device.name;
        else this.drones.set(device.id, { id: device.id, name: device.name, samples: {}, video: this.pendingVideo.get(device.id) ?? false });
      }
      return;
    }
    const parsed = parseTopic(message.topic);
    if (!parsed || parsed.orgId !== this.orgId) return;
    if (parsed.attribute === 'video') {
      const payload = message.payload as { enabled?: boolean } | null;
      this.pendingVideo.set(parsed.deviceId, payload?.enabled === true);
    }
    const drone = this.drones.get(parsed.deviceId);
    if (!drone) return;
    const field = parsed.attribute;
    const last = drone.samples[field];
    if (last && last.sequence >= sequence) return;
    const payload = message.payload as Record<string, unknown> | null;
    if (field === 'video') {
      drone.video = payload?.enabled === true;
      this.recordDrone(drone.id, drone.video ? 'Video enabled' : 'Video disabled', drone.name);
      return;
    }
    if (field === 'flight_status' && (last?.value as Record<string, unknown> | undefined)?.flight_status !== payload?.flight_status) {
      this.recordDrone(drone.id, 'Drone flight state', `${drone.name} · ${String(payload?.flight_status)}`);
    }
    if (field === 'alerts') this.recordDrone(drone.id, 'Drone alert', `${drone.name} · ${String(payload?.message)}`);
    drone.samples[field] = { sequence, sourceAt, value: message.payload };
  }

  private recordDrone(droneId: string, kind: string, detail: string): void {
    for (const incident of this.incidents.values()) if (!incident.closedAt && incident.droneIds.includes(droneId)) {
      this.commit(incident.id, 'simulator', { type: 'source' }, kind, detail);
    }
  }
}

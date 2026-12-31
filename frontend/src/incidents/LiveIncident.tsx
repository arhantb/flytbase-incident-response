import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { GlobalPositionPayload, IncidentDrone, IncidentFeature, IncidentPoint, IncidentView } from '@cockpit/protocol';
import { playWhep, type WhepState } from '../components/whep';
import { IncidentMap, type MapItem } from './IncidentMap';

type Action = (body: object, op?: string) => Promise<void>;
type Freshness = 'Live' | 'Delayed' | 'Stale' | 'Disconnected' | 'Unavailable';
function freshness(age: number | undefined, connected: boolean, live: number, delayed: number): Freshness {
  if (age === undefined) return 'Unavailable';
  if (!connected) return 'Disconnected';
  return age <= live ? 'Live' : age <= delayed ? 'Delayed' : 'Stale';
}
const ageText = (age: number | undefined) => age === undefined ? '' : ` · ${Math.floor(Math.max(0, age) / 1000)}s old`;
const coordinates = (point: IncidentPoint) => `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
const units: Record<string, string> = { percent: '%', voltage: 'V', temperature: '°C', remaining_flight_time: 's',
  height: 'm', elevation: 'm', horizontal: 'm/s', vertical: 'm/s', distance: 'm', yaw: '°', pitch: '°', roll: '°' };

function sampleFields(value: unknown, prefix = ''): Array<[string, string]> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if ('value' in value && 'unit' in value && typeof value.unit === 'string') return [[prefix, `${String(value.value)} ${value.unit}`]];
    return Object.entries(value).flatMap(([key, entry]) => sampleFields(entry, prefix ? `${prefix}.${key}` : key));
  }
  const unit = units[prefix.split('.').at(-1) ?? ''];
  const display = typeof value === 'number' && unit ? `${Number.isInteger(value) ? value : value.toFixed(2)} ${unit}` :
    value == null ? 'Unavailable' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return [[prefix || 'value', display]];
}

function IncidentVideo({ url, enabled }: { url: string; enabled: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const held = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [state, setState] = useState<WhepState>('connecting');
  const sample = useRef<{ at: number; interval: number }>();
  const [clock, setClock] = useState(performance.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(performance.now()), 250);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!enabled || paused || !video.current || !held.current) return;
    sample.current = undefined;
    return playWhep(url, video.current, held.current, setState, at => {
      const prior = sample.current;
      sample.current = { at, interval: prior && at - prior.at < 2000 ? prior.interval * 0.8 + (at - prior.at) * 0.2 : 0 };
    });
  }, [enabled, paused, url]);
  const age = sample.current && Math.max(0, clock - sample.current.at);
  const status: Freshness = !enabled || paused || age === undefined ? 'Unavailable' :
    age > 2000 ? (state === 'reconnecting' && age > 6000 ? 'Disconnected' : 'Stale') :
    age > 500 || (sample.current?.interval ?? 0) > 150 ? 'Delayed' : 'Live';
  return <section aria-label="Drone video"><h3>Drone video</h3>
    <p aria-label="Video freshness"><strong>{status}</strong>{enabled && !paused && ageText(age)}{paused && ' · paused for low bandwidth'}</p>
    {enabled && <button type="button" onClick={() => setPaused(value => !value)}>{paused ? 'Resume video' : 'Pause video'}</button>}
    {enabled && !paused && <div className="video-surface incident-video">
      <video ref={video} autoPlay muted playsInline className="video-player" aria-label="Selected drone live video" />
      <canvas ref={held} className="video-freeze-frame" width={640} height={360} hidden={state !== 'reconnecting'} aria-hidden="true" />
    </div>}
  </section>;
}

function DroneDetails({ id, drone, now, connected }: { id: string; drone: IncidentDrone; now: number; connected: boolean }) {
  const battery = (drone.samples.battery?.value as { percent?: number } | undefined)?.percent;
  const alert = (drone.samples.alerts?.value as { message?: string } | undefined)?.message;
  const fields = [...new Set(['global_position', 'attitude', 'battery', 'flight_status', 'heartbeat',
    ...Object.keys(drone.samples).filter(key => key !== 'alerts')])];
  return <section aria-label="Selected drone details">
    <h2>{drone.name}</h2>
    {typeof battery === 'number' && battery <= 25 && <p role="alert">Low battery · {battery}%</p>}
    {alert && <p>{alert}</p>}
    <IncidentVideo key={drone.id} url={`/api/incidents/${id}/video/${encodeURIComponent(drone.id)}/whep`} enabled={drone.video} />
    <h3>Drone telemetry</h3>
    <div className="incident-telemetry">
      {fields.map(key => {
        const sample = drone.samples[key];
        const age = sample ? now - sample.sourceAt : undefined;
        const fast = key === 'global_position' || key === 'attitude';
        return <div key={key}><h4>{key.replaceAll('_', ' ')}</h4>
          <p><strong>{freshness(age, connected, fast ? 1500 : 2500, fast ? 5000 : 6000)}</strong>{ageText(age)}</p>
          {sample && <dl>{sampleFields(sample.value).map(([name, value]) =>
            <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{value}</dd></div>)}</dl>}
        </div>;
      })}
    </div>
  </section>;
}

type Pending = { op: string; body: object };
export function LiveIncident({ view, now, connection, act }: {
  view: IncidentView; now: number; connection: boolean; act: Action;
}) {
  const [droneId, setDroneId] = useState('');
  const selected = view.drones.find(drone => drone.id === droneId) ?? view.drones[0];
  const [picked, setPicked] = useState<IncidentPoint>(view.center);
  const [draft, setDraft] = useState<IncidentPoint[]>([]);
  const [kind, setKind] = useState<IncidentFeature['kind']>('point');
  const [edit, setEdit] = useState<IncidentFeature>();
  const [title, setTitle] = useState('');
  const [problem, setProblem] = useState('');
  const [pending, setPending] = useState<Pending[]>([]);
  const sent = useRef(new Set<string>());
  const flushing = useRef(false);
  const [shareLocation, setShareLocation] = useState(false);
  const [featureId, setFeatureId] = useState('');
  const [withLocation, setWithLocation] = useState(false);
  const names = useMemo(() => new Map(view.people.map(person => [person.id, person.name])), [view.people]);

  function queue(body: object) { setPending(current => [...current, { op: crypto.randomUUID(), body }]); }
  useEffect(() => {
    if (!connection || !pending.length || flushing.current) return;
    const next = pending[0];
    flushing.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void act(next.body, next.op).then(() => {
      flushing.current = false;
      setPending(current => current.filter(entry => entry.op !== next.op));
    }).catch(error => {
      flushing.current = false;
      if ((error as { status?: number }).status) {
        setProblem((error as Error).message);
        setPending(current => current.filter(entry => entry.op !== next.op));
      } else {
        timer = setTimeout(() => setPending(current => [...current]), 2000);
      }
    });
    return () => { if (timer) clearTimeout(timer); };
  }, [connection, pending, act]);

  const mine = view.people.find(person => person.id === view.me);
  const myLocation = mine?.location;
  const action = useRef(act);
  action.current = act;
  useEffect(() => {
    if (!connection || !shareLocation || !myLocation) return;
    const timer = setInterval(() => {
      void action.current({ action: 'locate', location: { latitude: myLocation.latitude, longitude: myLocation.longitude } }).catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [connection, shareLocation, myLocation?.latitude, myLocation?.longitude]);

  useEffect(() => {
    if (!connection) return;
    for (const message of view.messages) if (message.author !== view.me && !message.delivered.includes(view.me) && !sent.current.has(message.id)) {
      sent.current.add(message.id);
      void action.current({ action: 'deliver', id: message.id }).catch(() => sent.current.delete(message.id));
    }
  }, [view.messages, view.me, connection]);

  const items = useMemo(() => {
    const map: MapItem[] = [{ id: 'center', label: 'Incident center', kind: 'point', points: [view.center], color: '#ffb45d' }];
    for (const person of view.people) if (person.location && person.status !== 'left') map.push({
      id: person.id, label: person.name, kind: 'point', points: [person.location], color: '#65e8cc',
    });
    for (const drone of view.drones) {
      const position = (drone.samples.global_position?.value as GlobalPositionPayload | undefined)?.position;
      if (position) map.push({ id: drone.id, label: drone.name, kind: 'point', points: [position], color: drone.id === selected?.id ? '#fdf59c' : '#8cc8ff' });
    }
    for (const feature of view.features) map.push({ id: feature.id, label: feature.title, kind: feature.kind, points: feature.points, color: '#ff9078' });
    if (draft.length) map.push({ id: 'draft', label: 'Draft', kind: kind === 'area' && draft.length >= 3 ? 'area' : draft.length === 1 ? 'point' : 'line', points: draft, color: '#f0ecff' });
    return map;
  }, [view.center, view.people, view.drones, view.features, selected?.id, draft, kind]);

  function place(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPicked({ latitude: Number(form.get('latitude')), longitude: Number(form.get('longitude')) });
  }
  function feature(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    queue({ action: 'feature', id: edit?.id, revision: edit?.revision, title, kind, points: draft.length ? draft : [picked] });
    setDraft([]); setEdit(undefined); setTitle('');
  }
  async function message(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    const fields = new FormData(target);
    const photo = fields.get('image');
    let image: string | undefined;
    if (photo instanceof File && photo.size) {
      if (photo.size > 200_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(photo.type)) {
        setProblem('Choose a PNG, JPEG or WebP image up to 200 KB');
        return;
      }
      image = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(photo);
      }).catch(() => undefined);
      if (!image) { setProblem('Could not read the selected image'); return; }
    }
    const look = fields.get('look') === 'on';
    queue({
      action: 'message', text: look ? `Drone team request · ${fields.get('text')}` : fields.get('text'),
      recipients: look ? [view.owner] : fields.getAll('recipients'), urgent: fields.get('urgent') === 'on', image,
      location: withLocation || look ? picked : undefined, featureId: featureId || undefined,
      droneId: fields.get('drone') === 'on' ? selected?.id : undefined,
    });
    target.reset();
    setFeatureId(''); setWithLocation(false);
  }

  return <>
    {pending.length > 0 && <p role="status">{pending.length} pending · not confirmed</p>}
    {problem && <p role="alert">{problem}</p>}
    <div className="incident-grid">
      <section aria-label="Shared picture">
        <h2>Shared picture</h2>
        <IncidentMap center={view.center} items={items} onPick={setPicked} />
        <p>Incident center {coordinates(view.center)}</p>
        <details><summary>Map coordinates</summary><ul>{items.map(item =>
          <li key={item.id}>{item.label} · {item.points.map(coordinates).join(' / ')}</li>)}</ul></details>
        <form className="incident-coordinates" onSubmit={place} key={coordinates(picked)}>
          <label>Map latitude<input name="latitude" type="number" step="any" min="-90" max="90" defaultValue={picked.latitude} required /></label>
          <label>Map longitude<input name="longitude" type="number" step="any" min="-180" max="180" defaultValue={picked.longitude} required /></label>
          <button>Pick coordinates</button>
        </form>
        <p>Picked location {coordinates(picked)}</p>
        <div className="incident-toolbar">
          <button onClick={() => { queue({ action: 'locate', location: picked }); setShareLocation(true); }}>Share my location</button>
          {shareLocation && <button onClick={() => setShareLocation(false)}>Pause location updates</button>}
          {view.role === 'owner' && <button onClick={() => queue({ action: 'center', location: picked })}>Move incident center</button>}
        </div>
        <h3>Map annotations</h3>
        <form className="incident-form" onSubmit={feature}>
          <label>Feature title<input required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label>Feature type<select value={kind} onChange={event => { setKind(event.target.value as IncidentFeature['kind']); setDraft([]); }}>
            <option value="point">Point</option><option value="line">Line</option><option value="area">Area</option>
          </select></label>
          {kind !== 'point' && <div className="incident-toolbar"><button type="button" onClick={() => setDraft(points => [...points, picked])}>Add picked vertex</button>
            <button type="button" onClick={() => setDraft([])}>Clear vertices</button><span>{draft.length} vertices</span></div>}
          <button>{edit ? 'Save revision' : 'Share annotation'}</button>
        </form>
        <ul>{view.features.map(feature => <li key={feature.id}>{feature.title} · {feature.kind} · revision {feature.revision} <button onClick={() => {
          setEdit(feature); setTitle(feature.title); setKind(feature.kind); setDraft(feature.kind === 'point' ? [] : feature.points); setPicked(feature.points[0]);
        }}>Edit {feature.title}</button></li>)}</ul>
      </section>
      <section aria-label="People and drones">
        <h2>Participants</h2>
        <ul aria-label="Participant roster">{view.people.map(person => {
          const age = person.location ? now - person.location.at : undefined;
          return <li key={person.id}><strong>{person.name}</strong> · {person.status}
            {person.location ? <div>{coordinates(person.location)} · {freshness(age, connection && person.status === 'connected', 6000, 15000)}
              {ageText(age)} · last moved {new Date(person.location.movedAt).toLocaleTimeString()}
              {person.location.heading !== undefined && ` · heading ${Math.round(person.location.heading)}°`}</div> : <div>Location Unavailable</div>}
          </li>;
        })}</ul>
        <h2>Drones</h2>
        <label>Selected drone<select value={selected?.id ?? ''} onChange={event => setDroneId(event.target.value)}>
          {view.drones.map(drone => <option key={drone.id} value={drone.id}>{drone.name}</option>)}
        </select></label>
        {selected ? <DroneDetails id={view.id} drone={selected} now={now} connected={connection && view.sourceConnected} /> : <p>No incident drones available</p>}
      </section>
      <section aria-label="Communication">
        <h2>Communication</h2>
        <form className="incident-form" onSubmit={event => void message(event)}>
          <label>Message<textarea name="text" required maxLength={1450} /></label>
          <fieldset><legend>Recipients (none means everyone)</legend>{view.people.filter(person => person.id !== view.me && person.status !== 'left').map(person =>
            <label key={person.id}><input name="recipients" type="checkbox" value={person.id} />{person.name}</label>)}</fieldset>
          <label>Photo (optional)<input name="image" type="file" accept="image/png,image/jpeg,image/webp" /></label>
          <label>Related annotation<select value={featureId} onChange={event => setFeatureId(event.target.value)}>
            <option value="">None</option>{view.features.map(feature => <option key={feature.id} value={feature.id}>{feature.title}</option>)}
          </select></label>
          <label><input type="checkbox" checked={withLocation} onChange={event => setWithLocation(event.target.checked)} />Include picked location</label>
          <label><input type="checkbox" name="drone" />Include selected drone</label>
          <label><input type="checkbox" name="look" />Send as a drone team request</label>
          <label><input type="checkbox" name="urgent" />Urgent</label>
          <button>Send message</button>
        </form>
        <div role="log" aria-label="Incident messages">{view.messages.slice().reverse().map(message => <article key={message.id} className={message.urgent ? 'incident-urgent' : ''}>
          <p><strong>{message.urgent && 'Urgent · '}{names.get(message.author) ?? message.author}</strong> · {message.recipients ? 'Targeted' : 'Everyone'} · {new Date(message.at).toLocaleTimeString()}</p>
          <p>{message.text}</p>
          {message.image && <img className="incident-photo" src={message.image} alt={message.text} />}
          {message.location && <p>{coordinates(message.location)}</p>}
          {message.featureId && <p>{view.features.find(feature => feature.id === message.featureId)?.title} · revision {message.featureRevision}</p>}
          {message.droneId && <p>{view.drones.find(drone => drone.id === message.droneId)?.name ?? message.droneId}</p>}
          <p>Accepted · Delivered {message.delivered.map(id => names.get(id) ?? id).join(', ') || 'none'} · Acknowledged {message.acknowledged.map(id => names.get(id) ?? id).join(', ') || 'none'}</p>
          {message.author !== view.me && !message.acknowledged.includes(view.me) &&
            <button onClick={() => queue({ action: 'acknowledge', id: message.id })}>Acknowledge</button>}
        </article>)}</div>
      </section>
    </div>
  </>;
}

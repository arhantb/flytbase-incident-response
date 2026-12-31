import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import type { DeviceInfo, IncidentView } from '@cockpit/protocol';
import { LiveIncident } from './LiveIncident';
import './incident.css';

const start = { latitude: 18.5613, longitude: 73.6944 };
const idToken = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');

class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function api<T>(path: string, body?: object, ownerKey?: string): Promise<T> {
  const response = await fetch(`/api/incidents${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(ownerKey ? { 'x-owner-key': ownerKey } : {}) },
    body: body && JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.error ?? 'Request failed');
  return result as T;
}

export function IncidentHome() {
  const navigate = useNavigate();
  const [key, setKey] = useState('');
  const [catalog, setCatalog] = useState<DeviceInfo[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef({ op: idToken(), credential: idToken() });

  async function loadDrones() {
    setError('');
    try {
      const devices = await api<DeviceInfo[]>('/catalog', undefined, key);
      setCatalog(devices);
      setSelected(devices.map(drone => drone.id));
    } catch (error) { setError((error as Error).message); }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const created = await api<{ id: string }>('', {
        ...attempt.current, title: fields.get('title'), name: fields.get('name'),
        center: { latitude: Number(fields.get('latitude')), longitude: Number(fields.get('longitude')) },
        droneIds: catalog ? selected : undefined,
      }, key);
      navigate(`/incidents/${created.id}`);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  return <main className="incident incident-home">
    <Link to="/">Operator cockpit</Link>
    <h1>Start an incident</h1>
    <form className="incident-form" onSubmit={create}>
      <label>Operator key<input type="password" required value={key} onChange={event => setKey(event.target.value)} autoComplete="off" /></label>
      <label>Owner name<input name="name" required maxLength={80} /></label>
      <label>Incident name<input name="title" required maxLength={120} /></label>
      <div className="incident-coordinates">
        <label>Latitude<input name="latitude" type="number" step="any" defaultValue={start.latitude} required /></label>
        <label>Longitude<input name="longitude" type="number" step="any" defaultValue={start.longitude} required /></label>
      </div>
      <button type="button" onClick={() => void loadDrones()}>Choose incident drones</button>
      {catalog && <fieldset><legend>Incident drones</legend>{catalog.map(drone =>
        <label key={drone.id}><input type="checkbox" checked={selected.includes(drone.id)}
          onChange={() => setSelected(current => current.includes(drone.id) ? current.filter(id => id !== drone.id) : [...current, drone.id])} />{drone.name}</label>)}</fieldset>}
      <button disabled={busy}>{busy ? 'Creating…' : 'Create incident'}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  </main>;
}

function useIncident(id: string) {
  const [view, setView] = useState<IncidentView>();
  const [connection, setConnection] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const offset = useRef(0);
  const active = useRef(true);
  const accept = (snapshot: IncidentView) => {
    offset.current = snapshot.now - Date.now();
    setView(snapshot);
    setError('');
  };

  useEffect(() => {
    active.current = true;
    let discarded = false;
    setLoaded(false);
    setView(undefined);
    void api<IncidentView>(`/${id}`).then(snapshot => { if (!discarded) accept(snapshot); }).catch(error => {
      if (!discarded) setError(error.message);
    }).finally(() => { if (!discarded) setLoaded(true); });
    return () => { discarded = true; active.current = false; };
  }, [id]);

  const live = Boolean(view && !view.closedAt && view.role !== 'reviewer');
  useEffect(() => {
    if (!live) return;
    const socket = io('/incidents', { path: '/incidents-socket', auth: { incident: id }, reconnectionDelayMax: 4000 });
    socket.on('connect', () => setConnection(true));
    socket.on('snapshot', accept);
    socket.on('telemetry', (update: Pick<IncidentView, 'drones' | 'sourceConnected' | 'now'>) => {
      offset.current = update.now - Date.now();
      setView(current => current && !current.closedAt ? { ...current, ...update } : current);
    });
    function ended() {
      setConnection(false);
      setView(undefined);
      setError('Live access ended');
    }
    socket.on('access-ended', ended);
    socket.on('connect_error', (error: Error) => {
      if (/Incident closed|Access denied|Live access|not found/i.test(error.message)) ended();
    });
    socket.on('disconnect', () => setConnection(false));
    return () => { socket.disconnect(); setConnection(false); };
  }, [id, live]);

  async function refresh() { const snapshot = await api<IncidentView>(`/${id}`); if (active.current) accept(snapshot); }
  async function act(body: object, op = idToken()) { await api(`/${id}/actions`, { ...body, op }); }
  return { view, connection, error, loaded, offset, refresh, act };
}

export function IncidentRoom() {
  const id = useParams().id!;
  return <Room key={id} id={id} />;
}

function Room({ id }: { id: string }) {
  const { view, connection, error, loaded, offset, refresh, act } = useIncident(id);
  const [invite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('invite'));
  const [requestError, setRequestError] = useState('');
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(false);
  const [links, setLinks] = useState<Partial<Record<'guest' | 'reviewer', string>>>({});
  const [clock, setClock] = useState(Date.now());
  const joinGuard = useRef(false);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (joinGuard.current || !invite) return;
    joinGuard.current = true;
    setBusy(true);
    setRequestError('');
    const fields = new FormData(event.currentTarget);
    const storageKey = `incident-join-${id}`;
    const credential = sessionStorage.getItem(storageKey) ?? idToken();
    sessionStorage.setItem(storageKey, credential);
    try {
      await api(`/${id}/join`, { invite, credential, name: fields.get('name'), organisation: fields.get('organisation') });
      await refresh();
      sessionStorage.removeItem(storageKey);
      window.history.replaceState(null, '', window.location.pathname);
    } catch (error) { setRequestError((error as Error).message); }
    finally { setBusy(false); joinGuard.current = false; }
  }

  async function share(role: 'guest' | 'reviewer') {
    setRequestError('');
    try {
      const { token } = await api<{ token: string }>(`/${id}/invite`, { role });
      setLinks(current => ({ ...current, [role]: `${location.origin}/incidents/${id}#invite=${token}` }));
    } catch (error) { setRequestError((error as Error).message); }
  }

  async function finish(action: 'leave' | 'close') {
    setBusy(true);
    setRequestError('');
    try {
      await act({ action });
      if (action === 'close') await refresh();
      else setLeft(true);
    } catch (error) { setRequestError((error as Error).message); }
    finally { setBusy(false); }
  }

  const people = useMemo(() => new Map(view?.people.map(person => [person.id, person.name])), [view?.people]);
  if (!loaded) return <main className="incident"><p>Loading incident…</p></main>;
  if (left) return <main className="incident"><h1>You left the incident</h1></main>;
  if (!view && invite && !/closed|ended/i.test(error)) return <main className="incident incident-home">
    <h1>Join incident</h1>
    <form className="incident-form" onSubmit={join}>
      <label>Your name<input name="name" required maxLength={80} /></label>
      <label>Organisation (optional)<input name="organisation" maxLength={100} /></label>
      <button disabled={busy}>{busy ? 'Joining…' : 'Join incident'}</button>
      {requestError && <p role="alert">{requestError}</p>}
    </form>
  </main>;
  if (!view) return <main className="incident"><h1>{error || 'Incident unavailable'}</h1></main>;

  const now = clock + offset.current;
  const elapsed = Math.max(0, Math.floor(((view.closedAt ?? now) - view.openedAt) / 1000));
  return <main className="incident">
    <header className="incident-header">
      <div><h1>{view.title}</h1><p>{view.closedAt ? 'Closed · Read-only record' : connection ? 'Open · Connected' : 'Open · Disconnected'}</p></div>
      <div><span>Elapsed {Math.floor(elapsed / 60)}m {elapsed % 60}s</span></div>
    </header>
    {!view.closedAt && <div className="incident-toolbar">
      {view.role === 'owner' ? <>
        <button onClick={() => void share('guest')}>Create guest invite</button>
        <button onClick={() => void share('reviewer')}>Create reviewer invite</button>
        <button disabled={busy} onClick={() => void finish('close')}>Close incident</button>
      </> : <button disabled={busy} onClick={() => void finish('leave')}>Leave incident</button>}
    </div>}
    {!view.closedAt && <div className="incident-invites">{(['guest', 'reviewer'] as const).map(role => links[role] &&
      <label key={role}>{role === 'guest' ? 'Guest invite link' : 'Reviewer invite link'}
        <input readOnly value={links[role]} onFocus={event => event.currentTarget.select()} />
      </label>)}</div>}
    {requestError && <p role="alert">{requestError}</p>}
    {view.closedAt
      ? <section aria-label="Incident record"><h2>Incident record</h2>
        <p>Started {new Date(view.openedAt).toLocaleString()} · Ended {new Date(view.closedAt).toLocaleString()}</p>
        <p>Participants {view.people.map(person => person.name).join(', ')}</p>
        <EventHistory view={view} people={people} />
        <h3>Shared material</h3>
        {view.messages.map(message => <article key={message.id}><p>{message.text}</p>
          {message.image && <img className="incident-photo" src={message.image} alt={message.text} />}
          {message.location && <p>{message.location.latitude.toFixed(5)}, {message.location.longitude.toFixed(5)}</p>}
        </article>)}
        <h3>Current annotations at close</h3>
        <ul>{view.features.map(feature => <li key={feature.id}>{feature.title} · {feature.kind} · revision {feature.revision}</li>)}</ul>
      </section>
      : <>
        <LiveIncident view={view} now={now} connection={connection} act={act} />
        <EventHistory view={view} people={people} />
      </>}
  </main>;
}

function EventHistory({ view, people }: { view: IncidentView; people: Map<string, string> }) {
  return <section aria-label="Incident history"><h2>Incident history</h2><ol className="incident-history">
    {view.events.slice().reverse().map(event => <li key={event.seq}>
      <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString()}</time>{' '}
      <strong>{event.kind}</strong> · {people.get(event.actor) ?? event.actor} · {event.detail}
      {event.location && <span> · {event.location.latitude.toFixed(5)}, {event.location.longitude.toFixed(5)}</span>}
    </li>)}
  </ol></section>;
}

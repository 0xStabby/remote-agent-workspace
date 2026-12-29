import { MachineUpdate } from './AgentUpdates';
import { CloneRepository } from './CloneRepository';
import { MachinePower } from './MachinePower';
import { HostResources } from './HostResources';
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../lib/api';
import type { HostView, Project } from '../lib/types';
import {
  defaults,
  providers,
  resourceFields,
  description,
  limits,
  machineName,
  resources,
  sizes,
  type Resources,
  type CloudCatalog,
  type MachineSpec,
  type MachineList,
  type MachineRequest,
  type Size,
} from '../lib/machines';
import './machines.css';

const labels: Record<MachineRequest['phase'], string> = {
  queued: 'Awaiting manager review',
  review: 'Plan ready for review',
  provisioning: 'Provisioning',
  enroll: 'Verify host key and network access',
  'sign-in': 'Sign in to the agent on the VM',
  ready: 'Provisioned',
  'resize-check': 'Resize awaiting verification · Guest disconnected',
  'snapshot-check': 'Snapshot operation awaiting provider verification · Guest disconnected',
  'removal-check': 'Removal awaiting provider verification',
  removed: 'Removal confirmed · Project archive retained separately',
  disconnected: 'Disconnected from RAW · VM retained · charges may continue',
  declined: 'Declined',
  check: 'Check manager before retrying',
};
const progressLabels: Record<NonNullable<MachineRequest['step']>, string> = {
  identity: 'Verify the SSH host key and guest ID',
  network: 'Check network enrollment',
  bootstrap: 'Check guest tools and agent installation',
  login: 'Sign in to the agent on the VM',
  socket: 'Check agent service and socket',
  connection: 'Verify the agent connection',
  registered: 'Registered with RAW',
};
export function Machines({
  hosts,
  projects,
  close,
  addProject,
  start,
}: {
  hosts: HostView[];
  projects: Project[];
  close: () => void;
  addProject: (h: HostView) => void;
  start: (project: Project) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<MachineList>(),
    [error, setError] = useState(''),
    [offline, setOffline] = useState(false);
  const [name, setName] = useState(''),
    [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false),
    [review, setReview] = useState(false);
  const [local, setLocal] = useState<Resources>({ ...sizes.medium }),
    [onBoot, setBoot] = useState(true);
  const instances = data?.providers?.length ? data.providers : defaults;
  const [selected, setSelected] = useState('');
  const current = instances.find((i) => i.id === selected) ?? instances[0];
  const options = current.proxmox;
  const priced = providers[current.provider].form === 'offers';
  const [layout, setLayout] = useState(''),
    [revision, setRevision] = useState<string>();
  const hardware = options?.layouts.find((item) => item.id === layout) ?? options?.layouts[0];
  const slot = options?.slots.find((item) => item.name === name);
  const changed =
    creating &&
    (!data?.enabled ||
      selected !== current.id ||
      (priced
        ? !!revision && !current.catalogue?.offers.some((item) => item.revision === revision)
        : revision !== options?.revision));
  const offer = current.catalogue?.offers.find((item) => item.revision === revision);
  const cloud = providers[current.provider].form === 'catalogue';
  const [attempt, retry] = useState(0);
  const [candidate, setCandidate] = useState(''),
    [root, setRoot] = useState('');
  const ssh = data?.ssh?.find((h) => h.id === candidate);
  const [catalog, setCatalog] = useState<CloudCatalog>();
  const [region, setRegion] = useState('yto'),
    [plan, setPlan] = useState('vc2-2c-4gb');
  const location = catalog?.regions.find((r) => r.id === region) ?? catalog?.regions[0];
  const choice = location?.plans.find((p) => p.id === plan) ?? location?.plans[0];
  const preset = (Object.keys(sizes) as Size[]).find(
    (k) => resources(sizes[k]) === resources(local),
  );
  const spec: MachineSpec | undefined = priced
    ? offer
    : cloud
      ? choice &&
        location && {
          provider: 'vultr',
          region: location.id,
          plan: choice.id,
          monthly: choice.monthly,
        }
      : options && (!slot || !hardware || local.memory < hardware.minimum)
        ? undefined
        : {
            provider: 'proxmox',
            ...local,
            onBoot,
            ...(hardware ? { layout: hardware.id, revision } : {}),
          };
  const details = hardware && options && (
    <div className="machinePlacement">
      <strong>{hardware.label}</strong>
      <small>
        {hardware.image} · {hardware.node} · {hardware.storage}
      </small>
      <small>
        {hardware.cpu} CPU · {hardware.minimum ? hardware.minimum + ' GiB minimum' : 'Fixed RAM'}
        {hardware.extraDisks.length
          ? ' · Extra disks ' + hardware.extraDisks.join(', ') + ' GiB'
          : ''}
      </small>
      <small>
        {hardware.bridge} · {hardware.vlan ? 'VLAN ' + hardware.vlan : 'Untagged'} · DNS{' '}
        {hardware.dns.join(', ')}
      </small>
      {slot && (
        <small>
          VM {slot.vmid} · {slot.address === 'dhcp' ? 'DHCP' : slot.address}
          {slot.gateway ? ' · Gateway ' + slot.gateway : ''}
        </small>
      )}
      <small>
        {hardware.template} · {options.profile} · {options.network} ·{' '}
        {options.allowFullAccess ? 'Full access optional' : 'Full access disabled'}
      </small>
      <small>
        {options.harness && options.harness !== 'codex'
          ? options.harness + ' · ACP over SSH'
          : options.remoteControl
            ? 'Remote Control'
            : 'Local socket'}
        {options.customSetup ? ' · Custom setup' : ''}
        {hardware.tags.length ? ' · Tags ' + hardware.tags.join(', ') : ''}
      </small>
    </div>
  );
  useEffect(() => {
    if (!creating || !cloud) return;
    let stale = false;
    void api<CloudCatalog>('machines/vultr').then(
      (result) => {
        if (!stale) setCatalog(result);
      },
      () => {
        if (!stale) setError('Vultr plans unavailable. Select the provider to retry.');
      },
    );
    return () => {
      stale = true;
    };
  }, [creating, cloud, current.id, attempt]);
  function choose(id: string) {
    setSelected(id);
    setLayout('');
    const next = instances.find((i) => i.id === id);
    setRevision(next?.proxmox?.revision ?? next?.catalogue?.offers[0]?.revision);
    if (options || instances.find((i) => i.id === id)?.proxmox) setName('');
    setCatalog(undefined);
    setError('');
    retry((n) => n + 1);
  }
  async function connect() {
    if (!ssh || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('machines/ssh', { id: ssh.id, root, harness: ssh.harness });
      setCandidate('');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to verify SSH host');
    } finally {
      setBusy(false);
    }
  }
  const generation = useRef(0);
  async function reload() {
    const seq = ++generation.current;
    try {
      const next = await api<MachineList>('machines');
      if (seq === generation.current) {
        setData(next);
        setOffline(false);
      }
    } catch {
      if (seq === generation.current) setOffline(true);
    }
  }
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    void reload();
    const timer = setInterval(() => void reload(), 10000);
    return () => {
      clearInterval(timer);
      element.close();
    };
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!spec || changed) return;
    if (!review) {
      setReview(true);
      return;
    }
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api('machines', { name, ...spec, instance: data?.providers ? current.id : undefined });
      setCreating(false);
      setName('');
      setReview(false);
      setSelected('');
      setCatalog(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check requests before retrying');
      setReview(false);
    } finally {
      await reload();
      setBusy(false);
    }
  }

  return (
    <dialog className="machines" ref={dialog} aria-labelledby="machines-title" onCancel={close}>
      <header>
        <div>
          <h2 id="machines-title">Machines</h2>
          <small>
            {hosts.filter((h) => h.state === 'online').length} of {hosts.length} connected
          </small>
        </div>
        <button aria-label="Close machines" onClick={close}>
          <X size={18} />
        </button>
      </header>
      {offline && (
        <p role="alert">Provisioning status unavailable. Check the manager before retrying.</p>
      )}
      {data && !creating && (
        <details className="machineSetup" open={!!data.ssh?.length}>
          <summary>Connect existing SSH host</summary>
          {data.ssh?.length ? (
            <>
              <label>
                Host and agent
                <select
                  disabled={busy}
                  value={candidate}
                  onChange={(e) => {
                    setCandidate(e.target.value);
                    setRoot(data.ssh?.find((h) => h.id === e.target.value)?.roots[0] ?? '');
                    setError('');
                  }}
                >
                  <option value="">Choose a host</option>
                  {data.ssh.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} · {h.harness}
                    </option>
                  ))}
                </select>
              </label>
              {ssh && (
                <>
                  <label>
                    Project root
                    <select disabled={busy} value={root} onChange={(e) => setRoot(e.target.value)}>
                      {ssh.roots.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </label>
                  <small>Verifies SSH and the agent. The host stays externally managed.</small>
                  <button disabled={busy} onClick={() => void connect()}>
                    {busy ? 'Verifying…' : 'Verify and connect'}
                  </button>
                </>
              )}
              {error && <p role="alert">{error}</p>}
            </>
          ) : (
            <small>{providers.ssh.setup}</small>
          )}
        </details>
      )}
      {data && !creating && (!data.enabled || data.providers) && (
        <details className="machineSetup">
          <summary>Provider setup</summary>
          {defaults
            .filter((d) => !data.enabled || !instances.some((i) => i.provider === d.provider))
            .map((d) => (
              <small key={d.id}>{providers[d.provider].setup}</small>
            ))}
          <small>Each account needs its own queue. Keep credentials on the manager.</small>
        </details>
      )}
      {data?.enabled && !creating && (
        <button
          className="primary"
          disabled={offline || busy}
          onClick={() => {
            setError('');
            setRevision(options?.revision ?? current.catalogue?.offers[0]?.revision);
            setLayout('');
            setSelected(current.id);
            setCreating(true);
          }}
        >
          Request server
        </button>
      )}
      {creating && (
        <form onSubmit={submit}>
          {changed && (
            <p role="alert">Provider configuration changed. Cancel and reopen the form.</p>
          )}
          <h3>{review ? 'Review request' : 'New server'}</h3>
          {review ? (
            <>
              <strong>{name}</strong>
              {data?.providers && <small>{current.label} · External manager approval</small>}
              <div>{spec && description(spec)}</div>
              {!changed && details}
              {cloud && choice && (
                <small>
                  {location?.city} · {resources(choice)}
                  <br />
                  Vultr base estimate before add-ons and taxes ·{' '}
                  {catalog && new Date(catalog.checked).toLocaleString()}
                </small>
              )}
            </>
          ) : (
            <>
              {options ? (
                <label>
                  Machine name
                  <select
                    required
                    value={slot?.name ?? ''}
                    onChange={(e) => setName(e.target.value)}
                  >
                    <option value="">Choose a reserved name</option>
                    {options.slots.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} · VM {s.vmid} · {s.address}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <>
                  <label>
                    Machine name
                    <input
                      required
                      maxLength={31}
                      pattern={machineName}
                      placeholder="payment-dev"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <small>
                    3–31 lowercase letters, digits or hyphens. Start with a letter and end with a
                    letter or digit.
                  </small>
                </>
              )}
              <div className="machineProviders" role="group" aria-label="Provider">
                {instances.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    aria-pressed={current.id === i.id}
                    onClick={() => choose(i.id)}
                  >
                    {i.label}
                  </button>
                ))}
              </div>
              {priced ? (
                current.catalogue ? (
                  <label>
                    Approved cloud configuration
                    <select
                      required
                      value={revision ?? ''}
                      onChange={(e) => setRevision(e.target.value)}
                    >
                      <option value="" disabled>
                        Choose a configuration
                      </option>
                      {current.catalogue.offers.map((item) => (
                        <option value={item.revision} key={item.revision}>
                          {item.region} · {item.plan} · {item.currency} {item.monthly}/mo
                        </option>
                      ))}
                    </select>
                    {offer && <small>{description(offer)}</small>}
                  </label>
                ) : (
                  <small>Ask the manager to publish fresh cloud options.</small>
                )
              ) : !cloud ? (
                <>
                  {options && hardware && (
                    <>
                      <label>
                        Proxmox configuration
                        <select value={hardware.id} onChange={(e) => setLayout(e.target.value)}>
                          {options.layouts.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      {details}
                      {hardware.minimum > local.memory && (
                        <small role="alert">Choose at least {hardware.minimum} GiB RAM.</small>
                      )}
                    </>
                  )}
                  <label>
                    Preset
                    <select
                      value={preset ?? 'custom'}
                      onChange={(e) => setLocal({ ...sizes[e.target.value as Size] })}
                    >
                      {Object.keys(sizes).map((k) => (
                        <option value={k} key={k}>
                          {resources(sizes[k as Size])}
                        </option>
                      ))}
                      <option disabled value="custom">
                        Custom
                      </option>
                    </select>
                  </label>
                  <div className="machineFields">
                    {resourceFields.map(({ key: k, label }) => (
                      <label key={k}>
                        {label}
                        <input
                          type="number"
                          inputMode="numeric"
                          min={limits[k][0]}
                          max={limits[k][1]}
                          required
                          value={local[k] || ''}
                          onChange={(e) => setLocal({ ...local, [k]: Number(e.target.value) })}
                        />
                      </label>
                    ))}
                  </div>
                  <label className="machineBoot">
                    <input
                      type="checkbox"
                      checked={onBoot}
                      onChange={(e) => setBoot(e.target.checked)}
                    />
                    Start when the host boots
                  </label>
                </>
              ) : location && choice ? (
                <>
                  <label>
                    Region
                    <select value={location.id} onChange={(e) => setRegion(e.target.value)}>
                      {catalog?.regions.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.city}, {r.country} ({r.id})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Cloud Compute plan
                    <select value={choice.id} onChange={(e) => setPlan(e.target.value)}>
                      {location.plans.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.cores} vCPU · {p.memory} GB · US${p.monthly}/mo
                        </option>
                      ))}
                    </select>
                  </label>
                  <small>
                    {choice.id} · {choice.disk} GB disk
                  </small>
                </>
              ) : (
                <small>{error ? 'Select Vultr to retry' : 'Loading Vultr plans…'}</small>
              )}
            </>
          )}
          {priced && current.catalogue && (
            <small>
              {current.provider === 'aws'
                ? '730-hour estimate includes encrypted gp3 storage and public IPv4. Hourly figure averages those costs. Taxes and additional usage excluded.'
                : 'Base estimate with IPv4 before usage and taxes.'}{' '}
              Billing begins on creation. Checked{' '}
              {new Date(current.catalogue.checked).toLocaleString()}.
            </small>
          )}
          {cloud && catalog && (
            <small>
              Vultr list price in USD before taxes or extras. Billing begins on creation.{' '}
              <a
                href="https://api.vultr.com/v2/plans?per_page=500"
                target="_blank"
                rel="noreferrer"
              >
                Vultr plans
              </a>{' '}
              · {new Date(catalog.checked).toLocaleString()}
            </small>
          )}
          <p>The provisioning manager chooses the operating system and network.</p>
          <small>
            Creation requires manager approval. Sign in on the new VM separately. Session
            permissions do not restrict network access.
          </small>
          {error && <p role="alert">{error}</p>}
          <footer>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (review) setReview(false);
                else {
                  setCreating(false);
                  setSelected('');
                  setCatalog(undefined);
                }
                setError('');
              }}
            >
              {review ? 'Edit' : 'Cancel'}
            </button>
            <button className="primary" disabled={busy || offline || !spec || changed}>
              {busy ? 'Sending…' : review ? 'Submit request' : 'Review'}
            </button>
          </footer>
        </form>
      )}
      {!!data?.requests.length && (
        <section>
          <h3>Server requests</h3>
          {data.requests.map((job) => (
            <article key={job.id}>
              <div>
                <strong>{job.name}</strong> {job.vmid && <small>VM {job.vmid}</small>}
                <small>
                  {job.step && ['enroll', 'sign-in', 'ready'].includes(job.phase)
                    ? progressLabels[job.step]
                    : labels[job.phase]}{' '}
                  ·{' '}
                  {job.instance &&
                    instances.find((i) => i.id === job.instance)?.label !==
                      providers[job.provider ?? 'proxmox'].label &&
                    (instances.find((i) => i.id === job.instance)?.label ?? job.instance) +
                      ' · '}{' '}
                  {job.resources ? 'Original request · ' : ''}
                  {description(job)}
                  {job.provider && job.provider !== 'proxmox' ? ' · Original base estimate' : ''}
                </small>
                {job.resources && (
                  <small>
                    Current allocation · {job.resources.cores} cores · {job.resources.memory} GiB
                    RAM
                  </small>
                )}
                {job.expiresAt && (
                  <small>
                    Temporary RAW access · {job.expired ? 'Expired' : 'Expires'}{' '}
                    {new Date(job.expiresAt).toLocaleString()} · VM retained · charges may continue
                  </small>
                )}
                {job.mobile && (
                  <small>
                    {job.mobile === 'confirmed'
                      ? 'Mobile pairing confirmed by operator'
                      : 'Mobile pairing unconfirmed'}
                  </small>
                )}
                <small>{job.id}</small>
                {job.power && (
                  <MachinePower
                    key={job.power.revision}
                    power={job.power}
                    reload={reload}
                    offline={offline}
                  />
                )}
              </div>
            </article>
          ))}
        </section>
      )}
      <section>
        <h3>Registered hosts</h3>
        {!hosts.length && <small>No hosts registered yet.</small>}
        {hosts.map((h) => (
          <article className="registeredHost" key={h.id}>
            <div>
              <strong>{h.name}</strong>
              {h.state === 'online' && <MachineUpdate host={h.id} harness={h.harness} />}
              {(h.agentAccess || (h.harness && h.harness !== 'codex')) && (
                <small>
                  {h.guestProfile === 'dedicated'
                    ? 'Dedicated agent'
                    : h.guestProfile === 'personal'
                      ? 'Personal guest'
                      : 'Agent'}{' '}
                  ·{' '}
                  {h.harness && h.harness !== 'codex'
                    ? 'Agent approvals · No RAW sandbox'
                    : h.agentAccess === 'workspace'
                      ? 'Full access disabled'
                      : 'Full access available'}
                </small>
              )}
              <small>
                {h.harness ?? 'codex'} ·{' '}
                {instances.find((i) => i.id === h.instance)?.label ?? 'Externally managed'}
              </small>
              <small>
                {h.vmid ? 'VM ' + h.vmid : 'SSH'} · {h.state} ·{' '}
                {projects.filter((p) => p.host === h.id).length} projects
              </small>
            </div>
            {h.state === 'online' && <button onClick={() => addProject(h)}>Add project</button>}
            {h.state === 'online' && !!h.roots.length && !!data?.cloneHosts?.length && (
              <CloneRepository host={h} allowed={data.cloneHosts} start={start} />
            )}
            <HostResources host={h.id} />
          </article>
        ))}
      </section>
    </dialog>
  );
}

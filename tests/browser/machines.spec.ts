import { expect, test } from '@playwright/test';
import { workspaceMock } from './workspace-mock';

for (const width of [390, 1280])
  test('review a Proxmox request at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const requests: object[] = [];
    let readings = 0;
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const req = route.request(),
        path = new URL(req.url()).pathname;
      let json: unknown = { data: [] };
      if (path === '/api/auth/status') json = { authenticated: true };
      if (path === '/api/state')
        json = {
          hosts: [
            {
              id: 'demo',
              name: 'Demo',
              state: 'offline',
              roots: ['/repos'],
              agentAccess: 'workspace',
              guestProfile: 'dedicated',
            },
          ],
          projects: [],
          preferences: {},
          requests: [],
        };
      if (path === '/api/machines/resources') {
        expect(req.postDataJSON()).toEqual({ host: 'demo' });
        readings++;
        const cap = { total: 8 * 1024 ** 3, available: 3 * 1024 ** 3 };
        json = {
          os: 'Example Linux',
          cpu: 23,
          cpus: 4,
          uptime: 4100,
          at: Date.now(),
          disk: cap,
          memory: cap,
          swap: { total: 0, available: 0 },
        };
      }
      if (path === '/api/machines/vultr')
        json = {
          checked: new Date().toISOString(),
          regions: [
            {
              id: 'yto',
              city: 'Toronto',
              country: 'CA',
              plans: [{ id: 'vc2-2c-4gb', cores: 2, memory: 4, disk: 80, monthly: 20 }],
            },
          ],
        };
      if (path === '/api/machines') {
        if (req.method() === 'POST') requests.push(req.postDataJSON());
        json = {
          enabled: true,
          providers:
            width === 1280
              ? [
                  { id: 'proxmox', label: 'Proxmox', provider: 'proxmox' },
                  { id: 'vultr', label: 'Vultr', provider: 'vultr' },
                ]
              : undefined,
          requests: requests.map((r, i) => ({ ...r, id: 'demo-request' + i, phase: 'queued' })),
        };
      }
      await route.fulfill({ json });
    });
    await page.goto('/');
    if (width < 700) await page.getByRole('button', { name: 'Expand navigation' }).first().click();
    await page.getByRole('button', { name: /^Machines/ }).click();
    const modal = page.getByRole('dialog', { name: 'Machines' });
    await expect(modal.getByText('Demo', { exact: true })).toBeVisible();
    await expect(modal.getByText('Dedicated agent · Full access disabled')).toBeVisible();
    expect(readings).toBe(0);
    await modal.getByText('Resources', { exact: true }).click();
    await expect(modal.getByText(/Example Linux/)).toBeVisible();
    await expect(modal.getByText('23%')).toBeVisible();
    expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await modal.getByText('Resources', { exact: true }).click();
    await expect(modal.getByText(/Example Linux/)).toHaveCount(0);
    expect(readings).toBe(1);
    await modal.getByText('Request server').click();
    await modal.getByLabel('Machine name').fill('payment-dev');
    await modal.getByLabel('Preset').selectOption('large');
    await modal.getByLabel('CPU cores').fill('6');
    await modal.getByLabel('Start when the host boots').uncheck();
    await modal.getByText('Review', { exact: true }).click();
    expect(requests).toHaveLength(0);
    await expect(modal.getByText(/6 cores · 16 GB RAM · 100 GB disk/)).toBeVisible();
    await modal.getByText('Submit request').click();
    await expect(modal.getByText(/Awaiting manager review/)).toBeVisible();
    expect(requests).toEqual([
      {
        ...(width === 1280 ? { instance: 'proxmox' } : {}),
        name: 'payment-dev',
        provider: 'proxmox',
        cores: 6,
        memory: 16,
        disk: 100,
        onBoot: false,
      },
    ]);
    expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await modal.getByText('Request server').click();
    await modal.getByLabel('Machine name').fill('cloud-dev');
    await modal.getByRole('button', { name: 'Vultr' }).click();
    await expect(modal.getByLabel('Region')).toHaveValue('yto');
    await modal.getByText('Review', { exact: true }).click();
    await expect(modal.getByText(/Toronto · 2 cores/)).toBeVisible();
    await modal.getByText('Submit request').click();
    await expect(modal.getByText('cloud-dev')).toBeVisible();
    expect(requests[1]).toEqual({
      ...(width === 1280 ? { instance: 'vultr' } : {}),
      name: 'cloud-dev',
      provider: 'vultr',
      region: 'yto',
      plan: 'vc2-2c-4gb',
      monthly: 20,
    });
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
  });

test('SSH registration works on mobile with provisioning disabled', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let selection: unknown;
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let json: unknown = { data: [] };
    if (path === '/api/auth/status') json = { authenticated: true };
    if (path === '/api/state') json = { hosts: [], projects: [], preferences: {}, requests: [] };
    if (path === '/api/machines')
      json = {
        enabled: false,
        requests: [
          {
            id: 'example-id',
            name: 'other',
            size: 'medium',
            phase: 'enroll',
            step: 'connection',
            mobile: 'pending',
          },
        ],
        ssh: selection
          ? []
          : [{ id: 'demo', name: 'Example', harness: 'codex', roots: ['/src', '/work'] }],
      };
    if (path === '/api/machines/ssh') selection = req.postDataJSON();
    await route.fulfill({ json });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation' }).first().click();
  await page.getByRole('button', { name: /^Machines/ }).click();
  const modal = page.getByRole('dialog', { name: 'Machines' });
  await expect(modal.getByText('Request server')).toHaveCount(0);
  await expect(modal.getByText(/Verify the agent connection/)).toBeVisible();
  await expect(modal.getByText('Mobile pairing unconfirmed')).toBeVisible();
  await modal.getByLabel('Host and agent').selectOption('demo');
  await modal.getByLabel('Project root').selectOption('/work');
  await modal.getByText('Verify and connect').click();
  await expect(modal.getByLabel('Host and agent')).toHaveCount(0);
  expect(selection).toEqual({ id: 'demo', root: '/work', harness: 'codex' });
});

test('review a reserved guest and choose an operator-approved Proxmox configuration on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: object[] = [];
  const base = {
    node: 'lab',
    image: 'local:iso/linux.img',
    storage: 'pool',
    bridge: 'vmbr1',
    dns: ['192.0.2.1'],
    tags: ['dev'],
    cpu: 'host',
    extraDisks: [],
    minimum: 0,
  };
  const proxmox = {
    revision: 'a'.repeat(64),
    profile: 'dedicated',
    network: 'ssh',
    remoteControl: true,
    allowFullAccess: false,
    slots: [{ name: 'code-dev', vmid: 345, address: 'dhcp' }],
    layouts: [
      { ...base, id: 'base', label: 'Minimal install', template: 'minimal' },
      {
        ...base,
        id: 'web',
        label: 'Browser tools',
        template: 'web',
        vlan: 33,
        minimum: 12,
        extraDisks: [64],
      },
    ],
  };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let json: unknown = { data: [] };
    if (path === '/api/auth/status') json = { authenticated: true };
    if (path === '/api/state') json = { hosts: [], projects: [], preferences: {}, requests: [] };
    if (path === '/api/machines') {
      if (req.method() === 'POST') requests.push(req.postDataJSON());
      json = {
        enabled: true,
        providers: [{ id: 'lab', label: 'Lab', provider: 'proxmox', proxmox }],
        requests: [],
      };
    }
    await route.fulfill({ json });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation' }).first().click();
  await page.getByRole('button', { name: /^Machines/ }).click();
  const modal = page.getByRole('dialog', { name: 'Machines' });
  await modal.getByText('Request server').click();
  await modal.getByLabel('Machine name').selectOption('code-dev');
  await modal.getByLabel('Proxmox configuration').selectOption('web');
  await expect(modal.getByText('Review', { exact: true })).toBeDisabled();
  await modal.getByLabel('Preset').selectOption('large');
  await modal.getByText('Review', { exact: true }).click();
  await expect(modal.getByText(/VLAN 33/)).toBeVisible();
  await expect(modal.getByText(/VM 345 · DHCP/)).toBeVisible();
  await expect(modal.getByText(/Extra disks 64 GiB/)).toBeVisible();
  expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  expect(requests).toEqual([]);
  await modal.getByText('Submit request').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toEqual({
    instance: 'lab',
    name: 'code-dev',
    provider: 'proxmox',
    layout: 'web',
    revision: proxmox.revision,
    cores: 8,
    memory: 16,
    disk: 100,
    onBoot: true,
  });
});

test('managed guest power actions require a second click and remain queued when reopened', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const actions: unknown[] = [];
  const id = 'abbba6c7-a68a-4212-a6ae-1daed537cb41',
    revision = '702448d8-a1df-442a-bdfd-d36288dff28b';
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let json: unknown = { data: [] };
    if (path === '/api/auth/status') json = { authenticated: true };
    if (path === '/api/state') json = { hosts: [], projects: [], preferences: {}, requests: [] };
    if (path === '/api/machines/power') {
      actions.push(req.postDataJSON());
      json = { queued: true };
    }
    if (path === '/api/machines') {
      const power = {
        id,
        revision,
        instance: 'lab',
        name: 'dev-box',
        scheduling: true,
        provider: 'proxmox',
        checked: Date.now(),
        state: 'running',
        actions: ['stop', 'restart'],
        phase: 'available',
        queued: actions.length > 0,
      };
      json = {
        enabled: true,
        providers: [{ id: 'lab', label: 'Lab', provider: 'proxmox' }],
        requests: [{ id, name: 'dev-box', instance: 'lab', size: 'small', phase: 'ready', power }],
      };
    }
    await route.fulfill({ json });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation' }).first().click();
  const open = page.getByRole('button', { name: /^Machines/ });
  await open.click();
  const modal = page.getByRole('dialog', { name: 'Machines' });
  await expect(modal.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
  await modal.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect(modal.getByText(/Save your work/)).toBeVisible();
  await modal.getByText('Cancel', { exact: true }).click();
  await modal.getByRole('button', { name: 'Stop', exact: true }).click();
  await modal.getByLabel('Stop guest').selectOption('later');
  await expect(modal.getByRole('button', { name: 'Request schedule' })).toBeDisabled();
  await modal.getByLabel('Shutdown time (local)').fill('2020-01-01T00:00');
  await expect(modal.getByRole('button', { name: 'Request schedule' })).toBeDisabled();
  const date = new Date(Date.now() + 86400000);
  await modal.getByLabel('Shutdown time (local)').fill(date.toISOString().slice(0, 16));
  await expect(modal.getByText(/Shutdown window starts/)).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Request schedule' })).toBeEnabled();
  await modal.getByLabel('Stop guest').selectOption('now');
  expect(actions).toHaveLength(0);
  expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await modal.getByRole('button', { name: 'Request stop' }).click();
  await expect(modal.getByText('Power request awaiting manager review')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand navigation' }).first().click();
  await open.click();
  await expect(modal.getByText('Power request awaiting manager review')).toBeVisible();
  expect(actions).toEqual([{ id, revision, action: 'stop', instance: 'lab' }]);
});

test('clone from Machines into a selected root on mobile without resubmitting', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const submissions: unknown[] = [];
  const project = { id: 'saved', name: 'work', path: '/work/work', host: 'demo', previews: [] };
  await page.routeWebSocket('**/api/events', () => {});
  await page.route('**/api/**', async (route) => {
    if (await workspaceMock(route)) return;
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let json: unknown = { data: [] };
    if (path === '/api/auth/status') json = { authenticated: true };
    if (path === '/api/state')
      json = {
        hosts: [
          { id: 'demo', name: 'Demo', state: 'online', roots: ['/repos', '/work'] },
          { id: 'away', name: 'Away', state: 'offline', roots: ['/repos'] },
        ],
        projects: submissions.length ? [project] : [],
        preferences: {},
        requests: [],
      };
    if (path === '/api/machines')
      json = { enabled: false, requests: [], cloneHosts: ['git.example.org'] };
    if (path === '/api/projects/clone') {
      submissions.push(req.postDataJSON());
      json = project;
    }
    await route.fulfill({ json });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand navigation' }).first().click();
  await page.getByRole('button', { name: /^Machines/ }).click();
  const modal = page.getByRole('dialog', { name: 'Machines' });
  await modal.getByRole('button', { name: 'Clone repository' }).click();
  const url = modal.getByLabel('Repository URL');
  await url.fill('https://user@git.example.org/project/demo');
  const submit = modal.getByRole('button', { name: 'Clone and add' });
  await expect(submit).toBeDisabled();
  await url.fill('git@git.example.org:group/demo.git');
  const folder = modal.getByLabel('New folder');
  await expect(folder).toHaveValue('demo');
  await modal.getByLabel('Project root').selectOption('/work');
  await folder.fill('../bad');
  await expect(submit).toBeDisabled();
  await folder.fill('work');
  await expect(modal.getByText('/work/work')).toBeVisible();
  expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await submit.click();
  await expect(modal.getByText('Project added')).toBeVisible();
  await expect(modal.getByRole('button', { name: 'New conversation' })).toBeVisible();
  await modal.getByRole('button', { name: 'Done', exact: true }).click();
  expect(submissions).toEqual([
    { host: 'demo', url: 'git@git.example.org:group/demo.git', root: '/work', folder: 'work' },
  ]);
});

for (const provider of ['aws', 'hcloud'])
  test('review the approved ' + provider + ' configuration on mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const requests: object[] = [];
    const offers = [
      {
        provider,
        plan: provider === 'aws' ? 'm6i.large' : 'cx23',
        region: provider === 'aws' ? 'us-east-1' : 'fsn1',
        image: provider === 'aws' ? 'ubuntu-24.04-amd64' : 'ubuntu-24.04',
        cores: 2,
        memory: 4,
        disk: 40,
        monthly: 6,
        hourly: 0.01,
        currency: provider === 'aws' ? 'USD' : 'EUR',
        revision: 'a'.repeat(64),
      },
    ];
    await page.routeWebSocket('**/api/events', () => {});
    await page.route('**/api/**', async (route) => {
      if (await workspaceMock(route)) return;
      const req = route.request(),
        path = new URL(req.url()).pathname;
      let json: unknown = { data: [] };
      if (path === '/api/auth/status') json = { authenticated: true };
      if (path === '/api/state') json = { hosts: [], projects: [], preferences: {}, requests: [] };
      if (path === '/api/machines') {
        if (req.method() === 'POST') requests.push(req.postDataJSON());
        json = {
          enabled: true,
          providers: [
            {
              id: 'lab',
              label: 'Lab',
              provider,
              catalogue: { instance: 'lab', checked: Date.now(), offers },
            },
            { id: 'other', label: 'Ocean', provider: 'digitalocean' },
          ],
          requests: [],
        };
      }
      await route.fulfill({ json });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Expand navigation' }).first().click();
    await page.getByRole('button', { name: /^Machines/ }).click();
    const modal = page.getByRole('dialog', { name: 'Machines' });
    await modal.getByText('Request server').click();
    await modal.getByRole('button', { name: 'Ocean' }).click();
    await expect(modal.getByText('Review', { exact: true })).toBeDisabled();
    await modal.getByRole('button', { name: 'Lab' }).click();
    await modal.getByLabel('Machine name').fill('example');
    await modal.getByText('Review', { exact: true }).click();
    await expect(
      modal.getByText(provider === 'aws' ? /AWS EC2 · us-east-1/ : /Hetzner Cloud · fsn1/),
    ).toBeVisible();
    if (provider === 'aws') await expect(modal.getByText(/730-hour estimate/)).toBeVisible();
    expect(await modal.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    expect(requests).toEqual([]);
    await modal.getByText('Submit request').click();
    await expect.poll(() => requests).toEqual([{ ...offers[0], name: 'example', instance: 'lab' }]);
  });

for (const harness of ['claude', 'hermes']) {
  test(
    'mobile ' + harness + ' session uses agent approvals and hides unavailable Codex controls',
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const thread = {
        id: 'remote',
        name: 'Example',
        preview: '',
        cwd: '/work',
        status: { type: 'idle' },
        updatedAt: 1,
        createdAt: 1,
        turns: [],
      };
      let emit!: (message: unknown) => void;
      let resync!: () => void;
      const replay: unknown[] = [];
      await page.routeWebSocket('**/api/events', (ws) => {
        resync = () => ws.send(JSON.stringify({ type: 'resync', host: 'lab' }));
        emit = (message) => ws.send(JSON.stringify({ type: 'event', host: 'lab', message }));
      });
      await page.route('**/api/**', async (route) => {
        if (await workspaceMock(route)) return;
        const path = new URL(route.request().url()).pathname;
        let json: unknown = { ok: true };
        if (path === '/api/auth/status') json = { authenticated: true };
        if (path === '/api/state')
          json = {
            hosts: [
              { id: 'lab', harness, state: 'online', roots: ['/work'] },
              { id: 'legacy', state: 'offline', roots: ['/work'] },
            ],
            projects: [],
            preferences: {},
            requests: [],
          };
        if (path === '/api/sessions/list') json = { data: [thread], nextCursor: null };
        if (path === '/api/sessions/read') json = { thread };
        if (path === '/api/sessions/open')
          json = {
            thread,
            modelProvider: harness,
            model: 'model-1',
            initialTurnsPage: { data: replay, nextCursor: null },
          };
        if (path === '/api/models')
          json = {
            data: [
              { id: 'one', model: 'model-1', isDefault: true },
              { id: 'two', model: 'model-2', availabilityNux: { message: 'new' } },
            ],
          };
        if (path === '/api/agent/update')
          json = { installed: '1.0.0', latest: '1.2.0', available: true, standalone: true };
        await route.fulfill({ json });
      });
      await page.goto('/hosts/lab/sessions/remote');
      const agent = harness === 'claude' ? 'Claude Code' : 'Hermes';
      await expect(page.getByLabel('Message ' + agent)).toBeEnabled();
      await expect(page.getByText('Give ' + agent + ' a task in this project.')).toBeVisible();
      await expect(page.getByLabel('Conversation permissions')).toHaveCount(0);
      await expect(page.getByText(/No RAW filesystem sandbox/)).toHaveCount(1);
      await expect(page.locator('.sessionMenu').getByText('Fork')).toHaveCount(0);
      await page.getByRole('button', { name: 'Try model' }).click();
      await expect(page.locator('.agentNotice')).toContainText(
        harness === 'claude' ? 'Claude Agent ACP' : 'Hermes',
      );
      await page.getByRole('button', { name: 'Later', exact: true }).click();
      const turn = { id: 'example-turn', items: [], status: 'inProgress' };
      emit({ method: 'turn/started', params: { threadId: thread.id, turn } });
      emit({
        method: 'item/agentMessage/delta',
        params: { threadId: thread.id, turnId: turn.id, itemId: 'reply', delta: 'Streamed sample' },
      });
      const transcript = page.locator('.transcript');
      await expect(transcript).toContainText('Streamed sample');
      await expect(transcript).toContainText(agent + ' · Reply in progress');
      emit({
        method: 'turn/completed',
        params: {
          threadId: thread.id,
          turn: {
            ...turn,
            status: 'completed',
            items: [{ id: 'reply', type: 'agentMessage', text: 'Streamed sample' }],
          },
        },
      });
      await expect(transcript).toContainText(agent + ' · Final reply');
      await expect(transcript).not.toContainText('Codex');
      replay.push({
        id: 'history-0',
        status: 'completed',
        items: [{ id: 'history-0-0', type: 'agentMessage', text: 'Streamed sample restored' }],
      });
      resync();
      await expect(transcript).toContainText('Streamed sample restored');
      await expect(transcript.getByText(/Streamed sample/)).toHaveCount(1);
    },
  );
}

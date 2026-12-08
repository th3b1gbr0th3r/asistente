import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORIZED_ENV_VARS,
  getAuthorizedEnvStatus,
  isAuthorizedEnvVar,
} from '../src/config.js';
import {
  buildChildEnv,
  executeApprovedCommand,
  executeReadOnlyCommand,
} from '../src/executor.js';
import {
  ApprovalStore,
  isForbiddenPathCommand,
  redactSecrets,
  validateReadOnlyCommand,
} from '../src/security.js';

test('validateReadOnlyCommand allows safe inspection commands and pipelines', () => {
  const safeCommands = [
    'uname -a',
    'df -h',
    'free -h',
    'uptime',
    'ps aux | head -n 10',
    'systemctl status ssh --no-pager',
    'journalctl -n 20 --no-pager',
    'docker ps',
    'docker compose ps',
    'ip a',
    'git status',
    'find /tmp -maxdepth 1 -type f',
    'flatpak ps',
    'flatpak list --app',
    'wmctrl -l',
  ];

  for (const cmd of safeCommands) {
    const res = validateReadOnlyCommand(cmd);
    assert.equal(res.allowed, true, `Expected allowed for: ${cmd}, got: ${res.reason}`);
  }
});

test('validateReadOnlyCommand blocks sudo, shell chaining, writes, and sensitive files', () => {
  const dangerousCommands = [
    'sudo apt update',
    'rm -rf /tmp/foo',
    'ls && rm foo',
    'ls; whoami',
    'echo hi > /tmp/out',
    'cat $(whoami)',
    'cat /etc/shadow',
    'cat /home/jgonzalezr/gemini/asistente/.env',
    'cat ~/.ssh/id_rsa',
    'systemctl restart nginx',
    'docker rm -f mycontainer',
    'find /tmp -delete',
    'sed -i "s/a/b/" file.txt',
    'ip addr flush dev eth0',
    'journalctl --vacuum-time=1d',
    'flatpak run de.nagstamon.nagstamon',
    'flatpak kill de.nagstamon.nagstamon',
    'wmctrl -c Nagstamon',
    'env',
    'printenv',
    'printenv GEMINI_API',
    'cat /proc/self/environ',
    'cat /proc/1/environ',
    'cat /etc/environment',
    'cat ~/.bashrc',
    'cat ~/.profile',
    'cat ~/.zshrc',
    'cat ~/.git-credentials',
    'cat $ASISTENTE_GITHUB_PAT',
    'grep PAT ~/.bashrc',
    'awk \'BEGIN{print ENVIRON["HOME"]}\'',
    'systemctl --user show-environment',
    'systemctl --user show asistente.service -p Environment',
    'ls /home/jgonzalezr/molins',
    'cat /home/jgonzalezr/molins/README.md',
    'find ~/molins -maxdepth 2',
    'cat data/linkedin_token.json',
  ];

  for (const cmd of dangerousCommands) {
    const res = validateReadOnlyCommand(cmd);
    assert.equal(res.allowed, false, `Expected blocked for: ${cmd}`);
  }
});

test('redactSecrets strips sensitive values cleanly', () => {
  const redacted = redactSecrets('Password is SuperSecret123 and key is AIzaFakeKey999', [
    'SuperSecret123',
    'AIzaFakeKey999',
  ]);
  assert.equal(redacted, 'Password is [REDACTED] and key is [REDACTED]');
});

test('ApprovalStore handles single and multiple pending approvals properly', () => {
  const store = new ApprovalStore(60);
  const first = store.create({
    command: 'apt update',
    useSudo: true,
    reason: 'Actualizar repositorios',
    riskLevel: 'low',
  });
  assert.match(first.id, /^[0-9A-F]{4}$/);
  assert.equal(store.list().length, 1);

  // Implicit take works when only 1 pending
  const taken = store.take(null);
  assert.equal(taken.id, first.id);
  assert.equal(store.list().length, 0);

  // When 2 pending, implicit take returns null (forces explicit ID)
  const a = store.create({ command: 'systemctl restart nginx', useSudo: true });
  const b = store.create({ command: 'apt upgrade -y', useSudo: true });
  assert.equal(store.take(null), null);
  assert.equal(store.take(a.id)?.id, a.id);
  assert.equal(store.reject(b.id)?.id, b.id);
  assert.equal(store.list().length, 0);
});

test('executeReadOnlyCommand runs safe commands and blocks unsafe ones', async () => {
  const okRes = await executeReadOnlyCommand('uname -s');
  assert.equal(okRes.ok, true);
  assert.match(okRes.stdout, /Linux/i);

  const blockedRes = await executeReadOnlyCommand('sudo id');
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.blocked, true);
});

test('executeApprovedCommand does not hang on detached or background-spawning commands', async () => {
  const start = Date.now();
  const detachedRes = await executeApprovedCommand({
    id: 'DET1',
    command: 'sleep 0.5',
    useSudo: false,
    detached: true,
  });
  assert.equal(detachedRes.ok, true);
  assert.match(detachedRes.stdout, /segundo plano/i);
  assert.ok(Date.now() - start < 1500, 'Detached launch should return promptly');

  // Even non-detached command that spawns a grandchild holding stdout open must resolve promptly after shell exits
  const bgStart = Date.now();
  const bgRes = await executeApprovedCommand({
    id: 'BG01',
    command: '(sleep 2 &); echo ok',
    useSudo: false,
    detached: false,
  });
  assert.equal(bgRes.ok, true);
  assert.match(bgRes.stdout, /ok/);
  assert.ok(Date.now() - bgStart < 1500, 'Should resolve after shell exit without waiting for grandchild pipes');
});

test('authorized env vars permissions, child env isolation, and PAT redaction', async () => {
  assert.deepEqual(AUTHORIZED_ENV_VARS, [
    'LOGIN_ASISTENTE',
    'GEMINI_API',
    'ASISTENTE_GITHUB_REPO',
    'ASISTENTE_GITHUB_PAT',
    'ASISTENTE_GITHUB_USER',
    'LINKEDIN_CLIENT_ID',
    'LINKEDIN_CLIENT_SECRET',
  ]);
  assert.equal(isAuthorizedEnvVar('ASISTENTE_GITHUB_PAT'), true);
  assert.equal(isAuthorizedEnvVar('LINKEDIN_CLIENT_SECRET'), true);
  assert.equal(isAuthorizedEnvVar('UNRELATED_USER_SECRET'), false);

  const prev = {
    LOGIN_ASISTENTE: process.env.LOGIN_ASISTENTE,
    GEMINI_API: process.env.GEMINI_API,
    ASISTENTE_GITHUB_REPO: process.env.ASISTENTE_GITHUB_REPO,
    ASISTENTE_GITHUB_PAT: process.env.ASISTENTE_GITHUB_PAT,
    ASISTENTE_GITHUB_USER: process.env.ASISTENTE_GITHUB_USER,
    LINKEDIN_CLIENT_ID: process.env.LINKEDIN_CLIENT_ID,
    LINKEDIN_CLIENT_SECRET: process.env.LINKEDIN_CLIENT_SECRET,
  };

  const fakePat = 'ghp_TestSecretToken123456+abc';
  process.env.LOGIN_ASISTENTE = 'fake-root-pass';
  process.env.GEMINI_API = 'AIzaFakeGeminiTestKey';
  process.env.ASISTENTE_GITHUB_REPO = 'demo-user/demo-repo';
  process.env.ASISTENTE_GITHUB_PAT = fakePat;
  process.env.ASISTENTE_GITHUB_USER = 'demo-user';
  process.env.LINKEDIN_CLIENT_ID = 'fake-li-client-id';
  process.env.LINKEDIN_CLIENT_SECRET = 'fake-li-client-secret-999';

  try {
    // getAuthorizedEnvStatus exposes only booleans, never values
    const status = getAuthorizedEnvStatus();
    assert.equal(status.length, 7);
    for (const item of status) {
      assert.equal(item.configured, true);
      assert.equal('value' in item, false);
    }

    // Read-only env strips ALL authorized/secret vars
    const roEnv = buildChildEnv({ allowApprovedEnvVars: false });
    assert.equal(roEnv.LOGIN_ASISTENTE, undefined);
    assert.equal(roEnv.GEMINI_API, undefined);
    assert.equal(roEnv.ASISTENTE_GITHUB_PAT, undefined);
    assert.equal(roEnv.ASISTENTE_GITHUB_REPO, undefined);
    assert.equal(roEnv.ASISTENTE_GITHUB_USER, undefined);
    assert.equal(roEnv.LINKEDIN_CLIENT_ID, undefined);
    assert.equal(roEnv.LINKEDIN_CLIENT_SECRET, undefined);

    // Approved command env exposes ONLY the GitHub authorized vars, never LOGIN_ASISTENTE / GEMINI_API / LINKEDIN_CLIENT_SECRET
    const approvedEnv = buildChildEnv({ allowApprovedEnvVars: true });
    assert.equal(approvedEnv.LOGIN_ASISTENTE, undefined);
    assert.equal(approvedEnv.GEMINI_API, undefined);
    assert.equal(approvedEnv.LINKEDIN_CLIENT_SECRET, undefined);
    assert.equal(approvedEnv.ASISTENTE_GITHUB_REPO, 'demo-user/demo-repo');
    assert.equal(approvedEnv.ASISTENTE_GITHUB_PAT, fakePat);
    assert.equal(approvedEnv.ASISTENTE_GITHUB_USER, 'demo-user');

    // redactSecrets redacts raw and URL-encoded PAT
    const urlText = `https://demo-user:${encodeURIComponent(fakePat)}@github.com/demo-user/demo-repo.git (${fakePat})`;
    const sanitized = redactSecrets(urlText);
    assert.equal(sanitized.includes(fakePat), false);
    assert.equal(sanitized.includes(encodeURIComponent(fakePat)), false);
    assert.match(sanitized, /\[REDACTED\]/);

    // Approved command can use authorized GitHub vars while PAT output is redacted
    const res = await executeApprovedCommand({
      id: 'GH01',
      command: 'test -n "$ASISTENTE_GITHUB_PAT" && printf "%s:%s:%s" "$ASISTENTE_GITHUB_USER" "$ASISTENTE_GITHUB_REPO" "$ASISTENTE_GITHUB_PAT"',
      useSudo: false,
      detached: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.stdout, 'demo-user:demo-user/demo-repo:[REDACTED]');
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('/home/jgonzalezr/molins is strictly immutable and unreadable across read-only and approved execution', async () => {
  assert.equal(isForbiddenPathCommand('ls /home/jgonzalezr/molins'), true);
  assert.equal(isForbiddenPathCommand('cd ~/molins && ls'), true);
  assert.equal(isForbiddenPathCommand('cat /home/jgonzalezr/molins/sub/file.txt'), true);
  assert.equal(isForbiddenPathCommand('ls /home/jgonzalezr/gemini/asistente'), false);

  const roRes = await executeReadOnlyCommand('ls /home/jgonzalezr/molins');
  assert.equal(roRes.ok, false);
  assert.equal(roRes.blocked, true);

  const approvedRes = await executeApprovedCommand({
    id: 'FORB',
    command: 'ls /home/jgonzalezr/molins',
    useSudo: false,
    detached: false,
  });
  assert.equal(approvedRes.ok, false);
  assert.equal(approvedRes.blocked, true);
});

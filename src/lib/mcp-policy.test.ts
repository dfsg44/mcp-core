import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIVILEGED_CAPABILITIES,
  READ_ONLY_CAPABILITIES,
  buildActiveAccountRecord,
  classifySqlOperation,
  classifyTerminalCommand,
  hasAccountCapability,
  normalizeWorkspacePath,
} from './mcp-policy';

test('opening any account defaults strictly to read-only capabilities without write or exec', () => {
  const account = buildActiveAccountRecord({
    name: 'سارة المهندسة',
    email: 'SARA@Cloud.IO ',
    now: '2026-12-12T10:00:00.000Z',
  });

  assert.equal(account.email, 'sara@cloud.io');
  assert.equal(account.name, 'سارة المهندسة');
  assert.equal(account.status, 'active');
  assert.equal(account.approvalStatus, 'read_only');
  assert.deepEqual(account.capabilities, [...READ_ONLY_CAPABILITIES]);
  assert.equal(account.capabilities.length, 4);

  for (const priv of PRIVILEGED_CAPABILITIES) {
    assert.equal(hasAccountCapability(account, priv), false);
  }
});

test('opening account rejects invalid email', () => {
  assert.throws(() => buildActiveAccountRecord({ email: 'not-an-email' }));
});

test('normalizeWorkspacePath strips leading slashes and blocks parent traversal', () => {
  assert.equal(normalizeWorkspacePath('/mcp_server/server.py'), 'mcp_server/server.py');
  assert.equal(normalizeWorkspacePath(''), '');
  assert.throws(() => normalizeWorkspacePath('../etc/passwd'));
  assert.throws(() => normalizeWorkspacePath('mcp_server/../../secret'));
});

test('classifyTerminalCommand blocks rm -rf variants and destructive commands', () => {
  assert.equal(classifyTerminalCommand('python3 mcp_server/server.py --check'), 'safe');
  assert.equal(classifyTerminalCommand('rm -rf /'), 'blocked');
  assert.equal(classifyTerminalCommand('rm -rf temp_dir'), 'blocked');
  assert.equal(classifyTerminalCommand('rm -fr .'), 'blocked');
  assert.equal(classifyTerminalCommand('rm --recursive /var/log'), 'blocked');
  assert.equal(classifyTerminalCommand('mkfs.ext4 /dev/sda1'), 'blocked');
  assert.equal(classifyTerminalCommand('dd if=/dev/zero of=/dev/sda'), 'blocked');
  assert.equal(classifyTerminalCommand(''), 'blocked');
});

test('classifySqlOperation separates read, write, and ddl', () => {
  assert.equal(classifySqlOperation('SELECT * FROM accounts;'), 'read');
  assert.equal(classifySqlOperation('INSERT INTO local_knowledge VALUES (1, "k", "c", "v", "now")'), 'write');
  assert.equal(classifySqlOperation('CREATE TABLE metrics (id INTEGER PRIMARY KEY)'), 'ddl');
});

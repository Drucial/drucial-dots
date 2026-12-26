import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyToolCall, isHighRiskBash } from '../home/private_dot_pi/private_agent/extensions/workflow-modes/utils.ts';

const risk = command => classifyToolCall('bash', { command });

test('quoted search terms are data, including in read-only command chains', () => {
  for (const command of [
    "rg 'args|--|app|kill' bin/run",
    "rg 'launch|Service|start' Sources",
    'grep -En "kill|shutdown" log',
    "tail -30 /tmp/server.log; git status --short; rg -n 'scratch|hidePane' Sources | head -50; rg -n 'args|--|app|kill' bin/run | head -90",
    "cd /tmp/work && rg -n 'struct Foo|enum Bar' Sources --type swift | head -23; rg -n 'func launch|\\.activate\\(|Service|\\.start\\(' App.swift | head -65",
  ]) {
    assert.equal(isHighRiskBash(command), false, command);
    assert.equal(risk(command), 'read-only', command);
  }
});

test('real commands and executable arguments still require approval', () => {
  for (const command of [
    'git rm PaneSwap.swift', 'kill 123', "rg 'hello' x; kill 123", "rg 'x' | sudo tee file",
    'rg "$(kill 123)" file', 'rg "`kill 123`" file', "rg 'x' <(kill 123)",
    "rg --pre 'kill' file", "rg '--pre=kill' foo file", "sh -c 'rg foo; kill 123'", "rg 'x' && git rm file",
    "rg 'kill' src | xargs rm", "rg 'kill' > .ssh/config",
  ]) assert.equal(risk(command), 'high-risk', command);
  assert.equal(risk("tail -30 /tmp/server.log; zen list | grep '1465-'; git status --short; rg -n 'args|--|app|kill' bin/run | head -90"), 'mutating');
  assert.notEqual(risk("rg 'hello' file > output"), 'read-only');
  assert.notEqual(risk("rg 'hello' file; touch output"), 'read-only');
});

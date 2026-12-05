import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyTextChange, diffDocuments } from '../doc_diff.js';

test('identical', () => {
  assert.equal(classifyTextChange('a\nb', 'a\nb'), 'NO_CHANGE');
});

test('format only', () => {
  assert.equal(
    classifyTextChange('Hello world', 'Hello   world\n'),
    'FORMAT_ONLY',
  );
});

test('real text change', () => {
  assert.equal(
    classifyTextChange('minimum 100', 'minimum 200'),
    'TEXT_CHANGE',
  );
});

test('whitespace removal is not a value change', () => {
  assert.equal(classifyTextChange('1. 2', '1.2'), 'TEXT_CHANGE');
});

test('identical documents', () => {
  const text = '# Rule\nminimum 100';
  const result = diffDocuments(text, text);
  assert.ok(result.identical);
  assert.deepEqual(result.changes, []);
});

test('modify paragraph', () => {
  const result = diffDocuments('# Rule\nminimum 100', '# Rule\nminimum 200');
  assert.ok(!result.identical);
  assert.equal(result.changes.length, 1);
  const change = result.changes[0];
  assert.equal(change.change_type, 'MODIFY');
  assert.ok(change.old.includes('100'));
  assert.ok(change.new.includes('200'));
});

test('format only diff', () => {
  const result = diffDocuments('# Rule\nminimum   100', '# Rule\nminimum 100\n');
  assert.ok(!result.identical);
  assert.equal(result.changes[0].change_type, 'FORMAT_ONLY');
});

test('added section', () => {
  const result = diffDocuments('# A\none', '# A\none\n\n# B\ntwo');
  const change = result.changes[0];
  assert.equal(change.change_type, 'ADD');
  assert.equal(change.section, 'B');
});

test('deleted section', () => {
  const result = diffDocuments('# A\none\n\n# B\ntwo', '# A\none');
  const change = result.changes[0];
  assert.equal(change.change_type, 'DELETE');
  assert.equal(change.section, 'B');
});

test('inserting paragraph does not modify following blocks', () => {
  const result = diffDocuments('# A\none', '# B\ntwo\n\n# A\none');
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0].change_type, 'ADD');
  assert.equal(result.changes[0].section, 'B');
});

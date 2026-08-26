import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeRequestedCharacters } from '../ui/project-input.mjs';

test('multiple requested characters are normalized without losing their settings', () => {
  assert.deepEqual(normalizeRequestedCharacters([
    { name: ' ミオ ', role: ' 主人公 ', description: ' 旅を始める ', referenceImagePath: ' assets/character-references/mio.png ', elementId: ' cast_mio ' },
    { name: 'レン', role: '相棒', description: 'ミオの幼なじみ' },
  ]), [
    { name: 'ミオ', role: '主人公', description: '旅を始める', referenceImagePath: 'assets/character-references/mio.png', elementId: 'cast_mio' },
    { name: 'レン', role: '相棒', description: 'ミオの幼なじみ', referenceImagePath: '', elementId: '' },
  ]);
});

test('requested characters are limited to eight', () => {
  const characters = Array.from({ length: 9 }, (_, index) => ({ name: `character-${index}` }));
  assert.throws(() => normalizeRequestedCharacters(characters), /最大8人/);
});

test('duplicate character names are rejected after normalization', () => {
  assert.throws(() => normalizeRequestedCharacters([{ name: 'MIO' }, { name: 'ｍｉｏ' }]), /重複/);
});

test('partially filled character settings require a name', () => {
  assert.throws(() => normalizeRequestedCharacters([{ role: '主人公' }]), /名前が必要/);
  assert.throws(() => normalizeRequestedCharacters([{ referenceImagePath: 'assets/character-references/hero.png' }]), /名前が必要/);
  assert.throws(() => normalizeRequestedCharacters([{ elementId: 'cast_hero' }]), /名前が必要/);
});

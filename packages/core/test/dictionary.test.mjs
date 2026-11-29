import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DICTIONARY_POLICY, DICTIONARY_SOURCE, SEASON_LABELS, WEATHER_LABELS,
  seasonLabel, weatherLabel, weatherTag, toPhysical, physicalUnit
} from '../src/dictionary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');

test('字段字典采用随包 Readme.txt，并明确记录未采用的网页公式', () => {
  assert.match(DICTIONARY_SOURCE, /Readme\.txt/);
  assert.match(DICTIONARY_POLICY.alternative, /未采用/);
  assert.deepEqual(SEASON_LABELS[1], '春季');
  assert.deepEqual(SEASON_LABELS[4], '冬季');
  assert.equal(weatherLabel(3), '小雨／小雪');
  assert.equal(weatherTag(1), '1 晴／少云');
  assert.equal(seasonLabel(9), null);
});

test('归一化值按 Readme 分母还原，空值不补零', () => {
  assert.equal(toPhysical(0.24, 'temp'), 0.24 * 41);
  assert.equal(toPhysical(0.5, 'atemp'), 25);
  assert.equal(toPhysical(0.83, 'hum'), 83);
  assert.ok(Math.abs(toPhysical(0.2, 'windspeed') - 13.4) < 1e-9);
  assert.equal(toPhysical(null, 'temp'), null);
  assert.equal(toPhysical('', 'temp'), null);
  assert.equal(physicalUnit('temp'), '°C');
  assert.equal(physicalUnit('hum'), '%');
});

test('浏览器端字典与服务端字典保持一致', () => {
  const web = fs.readFileSync(path.join(ROOT, 'apps', 'web', 'src', 'lib', 'dictionary.ts'), 'utf8');
  for (const token of ['41', '50', '100', '67', '晴／少云', '雾／多云', '小雨／小雪', '大雨／冰雪雾', '春季', '夏季', '秋季', '冬季']) {
    assert.ok(web.includes(token), '前端字典缺少 ' + token);
  }
  assert.match(web, /Readme\.txt/);
});

test('EDA 的天气分组带可读标签', async () => {
  const { eda } = await import('../src/statistics.mjs');
  const rows = [
    { dteday: '2026-01-01', hr: 0, weekday: 4, workingday: 1, cnt: 10, weathersit: 1, temp: 0.5, hum: 0.6 },
    { dteday: '2026-01-01', hr: 1, weekday: 4, workingday: 1, cnt: 12, weathersit: 2, temp: 0.5, hum: 0.6 }
  ];
  const result = eda(rows, { hasWeather: true, hasTemperature: true });
  assert.equal(result.weather.length, 2);
  assert.equal(result.weather[0].label, '晴／少云');
  assert.equal(result.weather[1].label, '雾／多云');
});

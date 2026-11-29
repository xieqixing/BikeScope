/**
 * UCI Bike Sharing field dictionary — ONE adopted source, no unresolved ambiguity.
 *
 * We use the Readme.txt shipped inside the official ZIP (distributed together with
 * hour.csv / day.csv). The UCI dataset web page gives a different normalisation
 * formula for temp/atemp; that alternative is deliberately NOT used here.
 *
 *   Readme.txt : temp = °C / 41, atemp = °C / 50, hum = % / 100, windspeed = km/h / 67
 *   Web page   : temp = (t - (-8)) / (39 - (-8)), atemp = (t - (-16)) / (50 - (-16))
 *
 * The raw normalised columns stay untouched on disk and in the model; physical
 * units are derived in the presentation layer only, so coefficients, Pearson r
 * and frozen experiment metrics are unchanged (linear rescaling).
 */
export const DICTIONARY_SOURCE = 'UCI Bike Sharing 随包 Readme.txt（与 hour.csv / day.csv 一同分发）';
export const DICTIONARY_ALTERNATIVE = 'UCI 数据集网页 Attribute Information：temp=(t+8)/47、atemp=(t+16)/66（未采用）';

/** Readme: "season (1:springer, 2:summer, 3:fall, 4:winter)". */
export const SEASON_LABELS = Object.freeze({ 1: '春季', 2: '夏季', 3: '秋季', 4: '冬季' });

/** Readme: four weathersit categories, condensed into readable Chinese labels. */
export const WEATHER_LABELS = Object.freeze({
  1: '晴／少云',
  2: '雾／多云',
  3: '小雨／小雪',
  4: '大雨／冰雪雾'
});

/** Readme: "The values are divided to <max>". */
export const PHYSICAL_SCALE = Object.freeze({
  temp: { divisor: 41, unit: '°C', label: '气温' },
  atemp: { divisor: 50, unit: '°C', label: '体感温度' },
  hum: { divisor: 100, unit: '%', label: '相对湿度' },
  windspeed: { divisor: 67, unit: 'km/h', label: '风速' }
});

export const DICTIONARY_POLICY = Object.freeze({
  adopted: DICTIONARY_SOURCE,
  alternative: DICTIONARY_ALTERNATIVE,
  season: '1 春／2 夏／3 秋／4 冬；名称表示官方编码，不代表按日历月份重新判定自然季节',
  weathersit: '1 晴／少云、2 雾／多云、3 小雨／小雪、4 大雨／冰雪雾',
  normalization: PHYSICAL_SCALE,
  scope: '底层数据集保留归一化原值；摄氏度/百分比/风速只在展示与图注中换算，不参与训练、审计与冻结指标。'
});

export function seasonLabel(code) {
  return SEASON_LABELS[Number(code)] ?? null;
}

export function weatherLabel(code) {
  return WEATHER_LABELS[Number(code)] ?? null;
}

/** "1 晴／少云" — keeps the numeric code for traceability alongside the name. */
export function weatherTag(code) {
  const label = weatherLabel(code);
  return label ? `${code} ${label}` : String(code);
}

export function seasonTag(code) {
  const label = seasonLabel(code);
  return label ? `${code} ${label}` : String(code);
}

/** Convert a normalised value to its physical unit. Null stays null (never zero-filled). */
export function toPhysical(normalized, field) {
  if (normalized === null || normalized === undefined || normalized === '') return null;
  const scale = PHYSICAL_SCALE[field];
  const value = Number(normalized);
  if (!scale || !Number.isFinite(value)) return null;
  return value * scale.divisor;
}

export function physicalUnit(field) {
  return PHYSICAL_SCALE[field]?.unit ?? null;
}

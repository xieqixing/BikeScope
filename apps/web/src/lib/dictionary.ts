/* UCI Bike Sharing 字段字典（浏览器端镜像）。
 * 权威定义在 packages/core/src/dictionary.mjs；本文件保持与之相同的常量，
 * 由 packages/core/test/dictionary.test.mjs 做一致性断言，避免双端标签漂移。
 * 采用随包 Readme.txt：temp=℃/41、atemp=℃/50、hum=%/100、windspeed=km/h/67；
 * UCI 数据集网页的 (t−t_min)/(t_max−t_min) 公式未采用。
 */

export const DICTIONARY_SOURCE = '随包 Readme.txt';

export const SEASON_LABELS: Record<number, string> = {
  1: '春季', 2: '夏季', 3: '秋季', 4: '冬季',
};

export const WEATHER_LABELS: Record<number, string> = {
  1: '晴／少云',
  2: '雾／多云',
  3: '小雨／小雪',
  4: '大雨／冰雪雾',
};

export const PHYSICAL_SCALE = {
  temp: { divisor: 41, unit: '°C', label: '气温' },
  atemp: { divisor: 50, unit: '°C', label: '体感温度' },
  hum: { divisor: 100, unit: '%', label: '相对湿度' },
  windspeed: { divisor: 67, unit: 'km/h', label: '风速' },
} as const;

export type PhysicalField = keyof typeof PHYSICAL_SCALE;

export function weatherLabel(code: number): string | null {
  return WEATHER_LABELS[code] ?? null;
}

/** "1 晴／少云"：同时保留编码与名称，既不丢失可追溯性，也不让读者猜数字含义。 */
export function weatherTag(code: number): string {
  return weatherLabel(code) ? `${code} ${weatherLabel(code)}` : String(code);
}

export function seasonTag(code: number): string {
  return SEASON_LABELS[code] ? `${code} ${SEASON_LABELS[code]}` : String(code);
}

/** 归一化值 → 物理量。仅用于绘图与坐标轴，null 原样保留，不补零。 */
export function toPhysical(normalized: number | null, field: PhysicalField): number | null {
  if (normalized === null || !Number.isFinite(normalized)) return null;
  return normalized * PHYSICAL_SCALE[field].divisor;
}

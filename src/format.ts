import {
  HOURS_PER_DAY,
  MILLISECONDS_PER_SECOND,
  MINUTES_PER_HOUR,
  SECONDS_PER_MINUTE,
} from "./text";

const THOUSAND = 1_000;
const MILLION = 1_000_000;
const COMPACT_SCALE = 10;
const COST_SMALL_THRESHOLD = 0.01;
const COST_SMALL_DECIMALS = 4;
const COST_DECIMALS = 2;

const formatMillions = (value: number): string =>
  `${Math.round((value / MILLION) * COMPACT_SCALE) / COMPACT_SCALE}m`;

export const compactNumber = (value: number): string => {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= MILLION) return formatMillions(value);
  if (Math.abs(value) >= THOUSAND) {
    const thousands = Math.round(value / THOUSAND);
    if (Math.abs(thousands) >= THOUSAND) return formatMillions(value);
    return `${thousands}k`;
  }
  return String(Math.round(value));
};

export const formatCost = (value: number): string =>
  value > 0 && value < COST_SMALL_THRESHOLD
    ? `$${value.toFixed(COST_SMALL_DECIMALS)}`
    : `$${value.toFixed(COST_DECIMALS)}`;

export const age = (from: number): string => {
  const total = Math.max(0, Math.floor((Date.now() - from) / MILLISECONDS_PER_SECOND));
  if (total < SECONDS_PER_MINUTE) return `${total}s`;
  const minutes = Math.floor(total / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  if (hours < HOURS_PER_DAY) return `${hours}h`;
  return `${Math.floor(hours / HOURS_PER_DAY)}d`;
};

export const ageSeconds = (from: number): number =>
  Math.max(0, Math.floor((Date.now() - from) / MILLISECONDS_PER_SECOND));

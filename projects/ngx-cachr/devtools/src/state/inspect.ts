/** A part of a value, as shown in a tree. */
export interface Child {
  readonly key: string | number;
  readonly label: string;
  readonly value: unknown;
}

const MAX_PREVIEW_LENGTH = 80;

/** The parts of a value, or `undefined` if it has none to show. */
export function childrenOf(value: unknown): readonly Child[] | undefined {
  if (typeof value !== 'object' || value === null || value instanceof Date) return undefined;
  if (Array.isArray(value) || value instanceof Set) {
    return Array.from(value as Iterable<unknown>, (item, index) => toChild(index, item));
  }
  if (value instanceof Map) {
    return Array.from(value as Map<unknown, unknown>, ([key, item], index) => ({
      key: index,
      label: preview(key),
      value: item,
    }));
  }
  const own = Object.entries(value).map(([key, item]) => toChild(key, item));
  if (!(value instanceof Error)) return own;
  const { name, message, cause } = value;
  const fields = [toChild('name', name), toChild('message', message)];
  if (cause !== undefined) fields.push(toChild('cause', cause));
  return [...fields, ...own.filter(({ key }) => !fields.some((field) => field.key === key))];
}

/** Describes a value in one short line. */
export function preview(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return shorten(JSON.stringify(value));
    case 'function':
      return `ƒ ${value.name || 'anonymous'}()`;
    case 'bigint':
      return `${value}n`;
    case 'object':
      return value === null ? 'null' : previewObject(value);
    default:
      return String(value);
  }
}

/** Whether a part of `value` can be replaced without losing anything else. */
export function isEditable(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Returns a copy of an editable value with one part replaced. */
export function withChild(parent: object, key: string | number, value: unknown): object {
  if (!Array.isArray(parent)) return { ...parent, [key]: value };
  const copy = [...(parent as unknown[])];
  copy[Number(key)] = value;
  return copy;
}

/** Returns `undefined` if the value cannot be written as JSON. */
export function toJson(value: unknown, indent?: number): string | undefined {
  try {
    return JSON.stringify(value, null, indent);
  } catch {
    return undefined;
  }
}

function toChild(key: string | number, value: unknown): Child {
  return { key, label: String(key), value };
}

function previewObject(value: object): string {
  if (value instanceof Date) return isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (value instanceof Error) return shorten(`${value.name}: ${value.message}`);
  if (Array.isArray(value)) return count(value.length, 'item');
  if (value instanceof Map || value instanceof Set) {
    return `${value.constructor.name} of ${count(value.size, 'item')}`;
  }
  const size = count(Object.keys(value).length, 'key');
  return isEditable(value) ? size : `${className(value)} with ${size}`;
}

function className(value: object): string {
  const { constructor } = value as { constructor?: unknown };
  return typeof constructor === 'function' && constructor.name ? constructor.name : 'Object';
}

function count(amount: number, unit: string): string {
  return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
}

function shorten(text: string): string {
  return text.length > MAX_PREVIEW_LENGTH ? `${text.slice(0, MAX_PREVIEW_LENGTH)}…` : text;
}

import type { CxResponse } from './response.js';
import {
  ACCEPTED,
  BAD_REQUEST,
  CREATED,
  FORBIDDEN,
  NOT_FOUND,
  NO_CONTENT,
  OK,
} from './httpStatus.js';

/** Marks an error class; set as a static on each SDK error class. */
const ERROR_KIND = Symbol.for('checkmarx-ts.errorKind');
/** Lists the error classes an instance belongs to, e.g. `['NotFoundError', 'CxError']`. */
const ERROR_KINDS = Symbol.for('checkmarx-ts.errorKinds');

type BrandedClass = { [ERROR_KIND]?: string };

/**
 * `instanceof` by brand rather than by prototype. Each entry point (`checkmarx-ts`,
 * `checkmarx-ts/sast`, `checkmarx-ts/sca`) bundles its own copy of these classes, as
 * do the ESM and CJS builds, so an error thrown by one copy would otherwise fail an
 * `instanceof` check against the class imported from another.
 */
function isBrandedInstance(cls: object, value: unknown): boolean {
  // A caller's own subclass carries no brand of its own: plain prototype check.
  if (!Object.hasOwn(cls, ERROR_KIND)) {
    return Function.prototype[Symbol.hasInstance].call(cls, value);
  }
  if (typeof value !== 'object' || value === null) return false;
  const kinds = (value as Record<PropertyKey, unknown>)[ERROR_KINDS];
  return Array.isArray(kinds) && kinds.includes((cls as BrandedClass)[ERROR_KIND]);
}

/**
 * Base error for every failure surfaced by the SDK.
 *
 * `instanceof CxError` (and its subclasses) holds whichever entry point or module
 * format the error was thrown from.
 *
 * @param msg  Human readable string describing the exception.
 * @param code Error code, normally the HTTP status code.
 */
export class CxError extends Error {
  static readonly [ERROR_KIND]: string = 'CxError';

  static override [Symbol.hasInstance](value: unknown): boolean {
    return isBrandedInstance(this, value);
  }

  readonly msg: string;
  readonly code: number;

  constructor(msg: string, code: number) {
    super(`CxError(msg=${msg}, code=${code})`);
    this.name = 'CxError';
    this.msg = msg;
    this.code = code;

    const kinds: string[] = [];
    for (let cls: unknown = new.target; cls && cls !== Error; cls = Object.getPrototypeOf(cls)) {
      if (Object.hasOwn(cls, ERROR_KIND)) kinds.push((cls as BrandedClass)[ERROR_KIND] as string);
    }
    Object.defineProperty(this, ERROR_KINDS, { value: kinds });
  }
}

/** http 400, bad request */
export class BadRequestError extends CxError {
  static override readonly [ERROR_KIND]: string = 'BadRequestError';

  constructor(msg: string) {
    super(msg, BAD_REQUEST);
    this.name = 'BadRequestError';
    this.message = `BadRequestError(http_code=400, msg=${msg})`;
  }
}

/** http 404, not found */
export class NotFoundError extends CxError {
  static override readonly [ERROR_KIND]: string = 'NotFoundError';

  constructor(msg?: string) {
    super(msg ?? '', NOT_FOUND);
    this.name = 'NotFoundError';
    this.message = `NotFoundError(http_code=404, msg=${msg ?? 'undefined'}).`;
  }
}

/**
 * Raise the error matching the response status, or return silently when the
 * request succeeded.
 */
export function checkResponseStatusCode(response: CxResponse): void {
  const statusCode = response.statusCode;
  if ([OK, CREATED, NO_CONTENT, ACCEPTED].includes(statusCode)) {
    return;
  }
  if (statusCode === BAD_REQUEST) {
    throw new BadRequestError(response.text);
  }
  if (statusCode === NOT_FOUND) {
    throw new NotFoundError();
  }
  if (statusCode === FORBIDDEN) {
    throw new CxError(
      `${response.text} Please check the scope in your configuration file, please check if you have permission`,
      statusCode,
    );
  }
  throw new CxError(response.text, statusCode);
}

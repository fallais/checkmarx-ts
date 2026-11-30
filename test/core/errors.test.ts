import { describe, expect, it } from 'vitest';
import { BadRequestError, CxError, NotFoundError } from '../../src/core/errors.js';

describe('error classes and instanceof', () => {
  it('keeps the class hierarchy', () => {
    const notFound = new NotFoundError('gone');
    expect(notFound).toBeInstanceOf(NotFoundError);
    expect(notFound).toBeInstanceOf(CxError);
    expect(notFound).toBeInstanceOf(Error);
    expect(notFound).not.toBeInstanceOf(BadRequestError);

    const base = new CxError('boom', 500);
    expect(base).toBeInstanceOf(CxError);
    expect(base).not.toBeInstanceOf(NotFoundError);
    expect(base).not.toBeInstanceOf(BadRequestError);
  });

  it('rejects values that are not SDK errors', () => {
    for (const value of [new Error('x'), { name: 'CxError' }, null, undefined, 'CxError', 42]) {
      expect(value instanceof CxError).toBe(false);
    }
  });

  it('keeps plain prototype semantics for a caller subclass', () => {
    class AppError extends CxError {}

    expect(new AppError('x', 1)).toBeInstanceOf(AppError);
    expect(new AppError('x', 1)).toBeInstanceOf(CxError);
    expect(new CxError('x', 1)).not.toBeInstanceOf(AppError);
    expect(new NotFoundError()).not.toBeInstanceOf(AppError);
  });

  it('keeps the messages and fields', () => {
    const error = new NotFoundError('gone');
    expect(error.name).toBe('NotFoundError');
    expect(error.code).toBe(404);
    expect(error.message).toBe('NotFoundError(http_code=404, msg=gone).');
    expect(Object.keys(error)).not.toContain('checkmarx-ts.errorKinds');
  });
});

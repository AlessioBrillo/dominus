// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { responseCache } from '../response-cache.js';

describe('responseCache', () => {
  it('makes the browser ask again on every GET, so a change shows at once', () => {
    const set = vi.fn();
    const req = { method: 'GET' } as Request;
    const res = { set } as unknown as Response;
    const next = vi.fn();

    responseCache()(req, res, next);

    expect(set).toHaveBeenCalledWith('Cache-Control', 'private, no-cache');
    expect(next).toHaveBeenCalledOnce();
  });

  it('does not set Cache-Control on non-GET requests', () => {
    const set = vi.fn();
    const req = { method: 'POST' } as Request;
    const res = { set } as unknown as Response;
    const next = vi.fn();

    responseCache()(req, res, next);

    expect(set).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });
});

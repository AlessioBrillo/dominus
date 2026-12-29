// SPDX-License-Identifier: AGPL-3.0-only
import type { Request, Response, NextFunction } from 'express';

/**
 * Cache-Control for the authenticated GET endpoints: `private, no-cache`.
 *
 * The browser may keep the response but asks again every time, and the ETag
 * turns an unchanged answer into a 304. A max-age here made the dashboard show
 * the state before the user's own change for a minute: an import ended with
 * "Imported 6 domains" above an empty portfolio.
 */
export function responseCache() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET') res.set('Cache-Control', 'private, no-cache');
    next();
  };
}

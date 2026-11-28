import { describe, expect, it } from 'vitest';
import { findDlc } from '../support/oe';

/**
 * The OpenEdge suites skip themselves when no OpenEdge installation is found. In CI jobs that are
 * meant to run them (DD_REQUIRE_OPENEDGE=1), a missing installation must fail instead of silently
 * reporting green.
 */
describe('OpenEdge availability', () => {
  it.runIf(process.env.DD_REQUIRE_OPENEDGE === '1')('finds an OpenEdge installation with a licence ($DLC)', () => {
    expect(findDlc(), `DD_REQUIRE_OPENEDGE=1 but no OpenEdge found (DLC=${process.env.DLC ?? ''}, progress.cfg missing?)`).toBeDefined();
  });
});

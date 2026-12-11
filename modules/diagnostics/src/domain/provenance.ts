/**
 * Provenance of a provider: an APPLICATION-CONTROLLED trust decision, never a property the provider declares about itself.
 *
 * The production adapter registers itself here when it was built with its own transport (no overridden `fetch`, no overridden
 * endpoint) together with the exact prototype and `analyze` function it was built with. A provider is a real-provider candidate
 * only while ALL of these still hold: it is registered, its prototype is the adapter's own prototype (so no subclass), `analyze`
 * is the adapter's own function (so no override on the prototype chain), and the instance has no own `analyze` property (so no
 * instance override). A Proxy, a wrapper, a subclass, a test double or a custom provider is therefore never a candidate.
 *
 * Trust boundary, stated plainly: this registry is not exported from the public entrypoint, so code outside the package cannot
 * attest anything, but code inside the package can; and it is not cryptographic proof that a request reached the real service
 * (a patched global `fetch`, a hostile proxy or a hostile network path are outside what it can detect). In AI-01R-F2 no live
 * inference is authorised, so no record is expected to carry a trusted classification from a real call.
 */
interface Expectation {
  readonly prototype: object;
  readonly analyze: unknown;
}

const registry = new WeakMap<object, Expectation>();

export function attestRealTransport(provider: object, expected: Expectation): void {
  registry.set(provider, expected);
}

export function isRealTransportAttested(provider: object): boolean {
  const expected = registry.get(provider);
  if (expected === undefined) return false;
  return (
    Object.getPrototypeOf(provider) === expected.prototype &&
    (provider as { analyze?: unknown }).analyze === expected.analyze &&
    !Object.prototype.hasOwnProperty.call(provider, 'analyze')
  );
}

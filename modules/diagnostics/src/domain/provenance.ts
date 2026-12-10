/**
 * Provenance of a provider. `kind` is whatever a provider object declares about itself and proves nothing. A provider counts
 * as a REAL-provider candidate only when the production adapter attested its own transport: it was built without an
 * overridden `fetch` or endpoint, so its requests go to the default OpenAI endpoint through the platform `fetch`.
 *
 * Trust boundary: this registry is module-private (it is not exported from the public entrypoint), so code outside this
 * package cannot attest a provider. Code INSIDE the package could, and the attestation is not cryptographic proof that a
 * request reached the real service: a patched global `fetch` or a hostile network path is outside what it can detect.
 */
const attested = new WeakSet<object>();

export function attestRealTransport(provider: object): void {
  attested.add(provider);
}

export const isRealTransportAttested = (provider: object): boolean => attested.has(provider);

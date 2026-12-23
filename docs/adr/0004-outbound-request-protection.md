# 4. Outbound requests: decide by address, at connection time

**Status:** accepted

## Context

A customer types an address and our worker calls it from inside our network. Without protection, `https://169.254.169.254/` or a host name that points to `10.0.0.5` reads things that no outsider should reach (server-side request forgery).

## Options

1. **Check the URL when it is saved.** A name can point somewhere else a minute later.
2. **Resolve, check, then request.** The HTTP client resolves again, and an attacker's DNS can answer differently the second time.
3. **Check inside the connection's own lookup.** The socket uses exactly the addresses that were checked.
4. **An egress proxy** such as smokescreen, which applies the same rule outside the application.

## Decision

Option 3, in [`address-policy.ts`](../../apps/worker/src/outbound/address-policy.ts):

- Only global unicast addresses are allowed. It is an allow-list, so ranges nobody thought of (NAT64, 6to4, carrier NAT) are refused without being named.
- If any address in a DNS answer is not public, the whole answer is refused.
- Literal addresses are checked before connecting, because Node skips the lookup for them.
- https only, no user name or password in the URL, redirects are never followed.
- The response is cut at 16 KB and one deadline covers DNS, connecting, waiting and reading.

The operator's own test receivers use a separate client that has no such check. An endpoint is either a receiver or an external address, never both, and that is a constraint in the database.

External endpoints are off unless `ALLOW_EXTERNAL_ENDPOINTS=true`, and the worker checks this as well as the API. A public demo that posts to any address would be a free tool for abuse.

## Costs

- Customers cannot deliver into a private network, even if they want to.
- Any port on a public address is allowed.

## When to revisit

With several services that make outbound calls, move the rule to an egress proxy and keep this one as the second layer.

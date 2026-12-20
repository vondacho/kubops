# kubops

Small Kubernetes dashboard to easily monitor and manage the pods of your namespaces — designed to be used from a smartphone, with every interaction recorded in a journal.

| Apps | Pod | Shell | Journal |
|---|---|---|---|
| scale (stepper) and rolling restart of Deployments / StatefulSets, CPU and memory per app, live and over time | status, logs (per container, previous), delete | run a command in a pod, quick-command chips, history | who did what, when, with what result |

**User journey:** [vondacho.github.io/kubops](https://vondacho.github.io/kubops/) (source: the [`gh-pages`](https://github.com/vondacho/kubops/tree/gh-pages) branch), a 14-slide walkthrough
of the app with real screens (arrow keys, click or swipe to navigate, <kbd>N</kbd> for speaker notes).

## Architecture

```
 phone browser ──HTTPS──▶ kubops pod (in its home namespace)
                           ├─ Angular SPA (static files)
                           ├─ /api  Node/Express backend ──▶ Kubernetes API (technical user, one RoleBinding per namespace)
                           └─ journal.jsonl (PVC, append-only, hash-chained) + stdout copy
```

The browser never talks to the Kubernetes API directly. The backend is the only thing holding cluster
credentials, which is what makes the journal trustworthy: **every** call goes through one place.

- `frontend/` — Angular 22, standalone components, signals, `httpResource`. Mobile-first: bottom tab bar,
  44px touch targets, bottom-sheet confirmations for every change, dark mode, safe-area insets, PWA manifest.
- `backend/` — Express 5 + `@kubernetes/client-node`. Uses the in-cluster ServiceAccount (or your kubeconfig locally).
- `deploy/kubops.yaml` — technical user (ServiceAccount), its ClusterRole, PVC, ConfigMap, Deployment, Service.
- `deploy/namespace-access.yaml` — the RoleBinding that grants one more namespace.

## Namespaces

One kubops instance can operate several namespaces. The namespace pill in the top bar is a picker
when more than one is enabled; the choice is remembered on the device, every screen follows it, and
every journal entry records it (the Journal tab shows the current namespace or all of them).

A namespace is usable only when **both** hold:

1. it is listed in `KUBOPS_NAMESPACES` (ConfigMap key `namespaces`); kubops refuses any other one and
   journals the attempt as `denied`;
2. the technical user is granted it in Kubernetes, with a RoleBinding to the `kubops` ClusterRole
   in that namespace. The ClusterRole is never bound cluster-wide, so Kubernetes itself refuses the rest.

To add a namespace:

```sh
kubectl -n payments apply -f deploy/namespace-access.yaml   # set the subject's namespace to kubops' own first
kubectl -n kubops edit configmap kubops                     # namespaces: "shop,payments"
kubectl -n kubops rollout restart deployment/kubops
```

The technical user is the `kubops` ServiceAccount. To use an existing technical user instead (for example
one managed by your identity provider), put its kubeconfig in a Secret and enable the commented `KUBECONFIG`
lines in `deploy/kubops.yaml`; bind that user in each namespace instead of the ServiceAccount. Prefer this
narrow role to a cluster-admin token: kubops can run shell commands in pods, so whatever its token may do,
every kubops user may do.

## The journal

Each API call to kubops produces one JSON line in `KUBOPS_JOURNAL_FILE`:

```json
{"id":"…","seq":42,"ts":"2026-12-19T06:21:43.120Z","requestId":"…","user":"alice","clientIp":"10.0.0.7",
 "kind":"shell","action":"pod.exec","target":"pod/payments-mshqt","params":{"command":"df -h"},
 "api":"POST /api/pods/payments-mshqt/exec","outcome":"ok","status":200,"durationMs":184,
 "exitCode":0,"stdout":"…","stderr":"","truncated":false,"prevHash":"…","hash":"…"}
```

- `kind`: `read` (lists, logs), `write` (scale, restart, delete), `shell` (exec, including the command, exit code and output), `auth` (rejected logins).
- Failures are journaled too (`outcome: error | denied`), including Kubernetes RBAC refusals and allow-list refusals.
- Entries are **hash-chained** (`hash = sha256(prevHash + entry)`); `GET /api/journal/verify` (shown as a badge in the Journal tab) detects any edited or deleted line.
- Each entry is also written to stdout (without command output), so your log stack (Loki, ELK…) keeps a copy outside the pod.
- Set `KUBOPS_JOURNAL_READS=false` to keep only changes, shell commands and auth events.

## Authentication

Pick one:

- **Tokens** — `KUBOPS_TOKENS=alice:<token>,bob:<token>` (from a Secret). The UI asks for the token once and keeps it on the device.
- **Auth proxy** — leave `KUBOPS_TOKENS` empty and put oauth2-proxy / your ingress' SSO in front. kubops reads the identity from `KUBOPS_USER_HEADER` (default `x-forwarded-user`). Make sure the service is only reachable through the proxy, since the header is trusted.

- **Tailscale** — when kubops is reached only through Tailscale (see [Phone access over Tailscale](#phone-access-over-tailscale)), leave `KUBOPS_TOKENS` empty and set `KUBOPS_USER_HEADER=tailscale-user-login`: the journal then records each person's tailnet login.

Without either, users are journaled as `anonymous`.

## Resource usage

Each app card shows its CPU and memory: the sum over its pods (pods belong to an app when its selector
matches their labels), against the summed limit, or the request when there is no limit. The meter turns
amber from 80 % and red above 95 %. Tapping an app opens its screen, with its pods and their usage, and
the pod screen shows the same for one pod.

- **Live** — read from the Kubernetes metrics API (`metrics.k8s.io`, served by
  [metrics-server](https://github.com/kubernetes-sigs/metrics-server)) when you open or refresh a screen;
  there is no polling. Without metrics-server, kubops says "Live usage unavailable" and still shows
  requests and limits. The `kubops` ClusterRole needs `get, list` on `metrics.k8s.io` `pods`.
- **History** — 1h, 6h and 24h charts, from Prometheus when `KUBOPS_PROMETHEUS_URL` is set (ConfigMap key
  `prometheus-url`). kubops queries the standard cAdvisor series scraped from the kubelets:

  ```promql
  sum(rate(container_cpu_usage_seconds_total{namespace="shop",pod=~"^orders-[a-z0-9]+-[a-z0-9]{5}$",container!="",container!="POD"}[5m]))
  sum(container_memory_working_set_bytes{namespace="shop",pod=~"…",container!="",container!="POD"})
  ```

  An app's history follows its pod names, so pods replaced since then still count (Deployment:
  `name-<hash>-<id>`, StatefulSet: `name-<n>`). The queries are built by the backend only; the browser
  passes nothing but the app and the range. If Prometheus wants a token, put it in a file and set
  `KUBOPS_PROMETHEUS_TOKEN_FILE`. Errors show as 502 (Prometheus refused or unreachable) or 504
  (no answer within 10 s).

Both are journaled as reads (`usage.read`, `usage.history`).

## Shell commands

`POST /api/pods/:pod/exec` runs `sh -c "<command>"` in the container (non-interactive, `KUBOPS_EXEC_TIMEOUT_MS`, output capped at `KUBOPS_MAX_OUTPUT_BYTES`).

- `KUBOPS_EXEC_ALLOWLIST` — one regular expression per line; when set, any command matching none of them is refused (and journaled as `denied`).
- `KUBOPS_QUICK_COMMANDS_FILE` — JSON array of `{ "label", "command", "container"? }` shown as one-tap chips.
- To disable the shell completely, remove the `pods/exec` rule from the `kubops` ClusterRole.

## Configuration

| Variable | Default | |
|---|---|---|
| `KUBOPS_NAMESPACES` | – | namespaces offered by the picker, comma-separated; each needs a RoleBinding |
| `KUBOPS_NAMESPACE` | first of `KUBOPS_NAMESPACES`, else the pod's own namespace | namespace selected by default |
| `KUBECONFIG` | – | kubeconfig of a technical user to act as, instead of the pod's ServiceAccount |
| `PORT` | `8080` | |
| `KUBOPS_JOURNAL_FILE` | `./data/journal.jsonl` | |
| `KUBOPS_JOURNAL_READS` | `true` | journal read operations |
| `KUBOPS_TOKENS` | – | `user:token,…` |
| `KUBOPS_USER_HEADER` | `x-forwarded-user` | identity header from an auth proxy |
| `KUBOPS_EXEC_ALLOWLIST` | – | regexes, one per line |
| `KUBOPS_EXEC_TIMEOUT_MS` | `30000` | |
| `KUBOPS_MAX_OUTPUT_BYTES` | `65536` | per stream |
| `KUBOPS_QUICK_COMMANDS_FILE` | – | |
| `KUBOPS_PROMETHEUS_URL` | – | Prometheus base URL for usage history; unset = live usage only |
| `KUBOPS_PROMETHEUS_TOKEN_FILE` | – | file holding a bearer token for Prometheus |
| `KUBOPS_STATIC_DIR` | – | serve the built SPA |
| `KUBOPS_DEMO` | – | `true` = in-memory fake namespaces (those of `KUBOPS_NAMESPACES`), for UI work |

## Deploy

CI publishes `ghcr.io/vondacho/kubops:latest` and `ghcr.io/vondacho/kubops:sha-<commit>` on every push to `main`
(pull requests only build the image). CI then commits `deploy/kubops.yaml` on `main` with that `sha-` tag
(`Deploy image sha-… [skip ci]`), so the manifest on `main` always points at the latest published build.

```sh
kubectl -n shop create secret generic kubops-tokens --from-literal=tokens='alice:change-me'
kubectl -n shop apply -f deploy/kubops.yaml
kubectl -n shop port-forward svc/kubops 8080:80   # or expose it with an Ingress (HTTPS!)
```

### Phone access over Tailscale

[Tailscale](https://tailscale.com) puts kubops on your private tailnet: the phone reaches it at
`https://kubops.<tailnet>.ts.net` with the Tailscale app on, and nothing is exposed on the internet.

1. In the tailnet admin console, enable MagicDNS and HTTPS certificates, and create an OAuth client for the operator.
2. Install the [Tailscale Kubernetes operator](https://tailscale.com/kb/1236/kubernetes-operator) with Helm, using
   that OAuth client (it needs `tag:k8s-operator` to own `tag:k8s` in the tailnet policy).
3. `kubectl -n kubops apply -f deploy/tailscale.yaml`: an Ingress of class `tailscale`, and a NetworkPolicy that only
   lets the Tailscale proxy reach kubops.
4. In the tailnet policy, allow only the on-call people (a group) to reach `tag:k8s`, or a dedicated tag set with the
   `tailscale.com/tags` annotation.
5. Identity: either keep kubops tokens, or drop them and set `KUBOPS_USER_HEADER=tailscale-user-login`. Tailscale
   Serve, which the operator's Ingress uses, adds that header with the login of the person's device. The header is
   trusted, so kubops must not be reachable any other way (no other Ingress or LoadBalancer). After switching, open a
   few screens and check that the journal shows tailnet logins, not `anonymous`; requests from tagged devices carry
   no login.

## Develop

```sh
# backend against a fake namespace (or drop KUBOPS_DEMO to use your current kubeconfig)
cd backend && npm i && KUBOPS_DEMO=true KUBOPS_NAMESPACES=shop,catalog,monitoring KUBOPS_QUICK_COMMANDS_FILE=examples-quick-commands.json npm run dev
# frontend with /api proxied to :8080
cd frontend && npm i && npm start        # http://localhost:4200
# tests
(cd backend && npm test) && (cd frontend && npx ng test --watch=false)
```

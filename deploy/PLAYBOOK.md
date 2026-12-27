# kubops playbook

How to install, run and repair kubops. For what each setting means, see the [README](../README.md).

Commands are run from the repository root and assume kubops lives in its own namespace, `kubops`:

```sh
NS=kubops
```

| I want to… | Go to |
|---|---|
| install it | [1](#1-install) |
| check it is healthy | [2](#2-health-check) |
| upgrade or roll back | [3](#3-upgrade-and-roll-back) |
| add or remove a namespace | [4](#4-namespaces) |
| add, rotate or revoke a user | [5](#5-users-and-tokens) |
| change or disable shell commands | [6](#6-shell-commands) |
| back up, check or archive the journal | [7](#7-journal) |
| fix something | [8](#8-troubleshooting) |
| respond to a leak or misuse | [9](#9-security-incident) |
| remove it | [10](#10-uninstall) |
| reach it from my phone over Tailscale | [11](#11-phone-access-over-tailscale) |
| show CPU and memory, live and over time | [12](#12-cpu-and-memory-usage) |

## Know before you operate

- **Re-applying `kubops.yaml` resets the ConfigMap**, including `namespaces` (back to `""`) and the
  allow-list. It also recreates the home RoleBinding. Use `set image` for routine upgrades (section 3).
- **No `kubops-tokens` Secret means no login.** The Secret is optional in the manifest, so kubops starts
  without it and trusts the `x-forwarded-user` header. Only run that way behind an auth proxy.
- **Do not let kubops operate its own namespace.** The "Env" quick command run on the kubops pod prints
  every user's token, and the journal keeps the output. Section 1 avoids this.
- **Configuration is read at startup.** Restart after any ConfigMap or Secret change.
- **One replica only**, and each restart is a short outage: the journal is a single file on a ReadWriteOnce volume.
- **Re-applying `kubops.yaml` also resets `KUBOPS_USER_HEADER`** to `x-forwarded-user`. If you identify users by
  their Tailscale login (section 11), set it again after any re-apply.

## 1. Install

Creating the ClusterRole needs cluster-level rights, once.

```sh
kubectl create namespace $NS

# one user:token pair per person, comma-separated; hand each token over privately
kubectl -n $NS create secret generic kubops-tokens \
  --from-literal=tokens="alice:$(openssl rand -hex 24),bob:$(openssl rand -hex 24)"

kubectl -n $NS apply -f deploy/kubops.yaml

# operate other namespaces, not kubops' own
kubectl -n $NS delete rolebinding kubops
kubectl -n shop apply -f deploy/namespace-access.yaml
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"namespaces":"shop"}}'

kubectl -n $NS rollout restart deployment/kubops
kubectl -n $NS rollout status deployment/kubops
```

Then run the health check. Expose the service through an HTTPS Ingress, since tokens travel in a request header, or keep it private and reach it over Tailscale (section 11).

## 2. Health check

```sh
kubectl -n $NS get deploy,pod -l app=kubops
kubectl -n $NS get pvc kubops-journal
kubectl -n $NS logs deploy/kubops | grep 'kubops listening'
```

The startup line must show `"auth":"token"` (or `header:…` if you use a proxy), the expected `namespaces`,
an `execAllowlist` count above 0 (0 means any command is allowed), and `"history":"prometheus"` if you set a
Prometheus URL (`"off"` otherwise; section 12).

Check the API and the journal:

```sh
kubectl -n $NS port-forward svc/kubops 8080:80      # in another terminal
TOKEN=…                                             # your own token
curl -s localhost:8080/api/healthz                                                  # {"ok":true}
curl -s -H "Authorization: Bearer $TOKEN" localhost:8080/api/session
curl -s -H "Authorization: Bearer $TOKEN" localhost:8080/api/ns/shop/pods           # proves RBAC works
curl -s -H "Authorization: Bearer $TOKEN" localhost:8080/api/journal/verify         # {"ok":true,…}
```

`healthz` only proves the process is up. It does not test Kubernetes access or the journal volume.

## 3. Upgrade and roll back

CI publishes `sha-<commit>` for each push to `main` and commits that tag to `deploy/kubops.yaml`.
That workflow does not deploy to the cluster; you do.

**Routine upgrade** (only the image changed):

```sh
git pull
IMAGE=$(sed -n 's/.*image: \(ghcr.io[^ ]*\).*/\1/p' deploy/kubops.yaml); echo "$IMAGE"
kubectl -n $NS set image deployment/kubops kubops="$IMAGE"
kubectl -n $NS rollout status deployment/kubops
```

**Upgrading to the release with CPU and memory usage:** the image alone does not grant the new permission.
Add it to the ClusterRole (cluster-level rights, once), then upgrade as usual:

```sh
kubectl patch clusterrole kubops --type=json \
  -p '[{"op":"add","path":"/rules/-","value":{"apiGroups":["metrics.k8s.io"],"resources":["pods"],"verbs":["get","list"]}}]'
```

Without it the Apps screen says "Live usage unavailable: kubops may not read metrics.k8s.io pods"; nothing else breaks.

**The manifest itself changed:** review the diff, apply, then restore your local settings.

```sh
kubectl -n $NS get configmap kubops -o yaml > kubops-configmap.backup.yaml
kubectl -n $NS diff -f deploy/kubops.yaml
kubectl -n $NS apply -f deploy/kubops.yaml
kubectl -n $NS delete rolebinding kubops
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"namespaces":"shop,payments"}}'
# also restore exec-allowlist, quick-commands.json and prometheus-url if you had customised them
kubectl -n $NS rollout restart deployment/kubops
```

**Roll back** (does not revert the ConfigMap, Secret or journal):

```sh
kubectl -n $NS rollout history deployment/kubops
kubectl -n $NS rollout undo deployment/kubops        # or --to-revision=N
```

## 4. Namespaces

**Add** `payments`. Both the RoleBinding and the list entry are required:

```sh
# the subject namespace in this file must be the one kubops runs in (default: kubops)
kubectl -n payments apply -f deploy/namespace-access.yaml
kubectl -n $NS get configmap kubops -o jsonpath='{.data.namespaces}'; echo    # current list
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"namespaces":"shop,payments"}}'
kubectl -n $NS rollout restart deployment/kubops
```

The patch replaces the whole list. The first entry is the default namespace.

**Check** what kubops may do there:

```sh
SA=system:serviceaccount:$NS:kubops
kubectl -n payments auth can-i list pods --as=$SA
kubectl -n payments auth can-i patch deployments --as=$SA
kubectl -n payments auth can-i create pods --subresource=exec --as=$SA
```

**Remove** `payments`. Deleting the RoleBinding cuts access immediately:

```sh
kubectl -n payments delete rolebinding kubops
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"namespaces":"shop"}}'
kubectl -n $NS rollout restart deployment/kubops
```

Never leave the list empty: kubops then falls back to its own namespace.

## 5. Users and tokens

All users share one Secret value, so adding, rotating and revoking are the same operation: write the full new list.

```sh
# current value (prints secrets to your terminal)
kubectl -n $NS get secret kubops-tokens -o jsonpath='{.data.tokens}' | base64 -d; echo

kubectl -n $NS create secret generic kubops-tokens \
  --from-literal=tokens='alice:<token>,carol:<new token>' \
  --dry-run=client -o yaml | kubectl -n $NS apply -f -
kubectl -n $NS rollout restart deployment/kubops
kubectl -n $NS rollout status deployment/kubops
```

- The old token works until the restart completes.
- One token per user name; tokens must not contain commas.
- An entry without `user:` stops kubops from starting, and the bad entry is printed in the logs. Rotate it if it was a real token.
- Every user has the same rights. There are no per-user roles.

## 6. Shell commands

Edit `exec-allowlist` (one regular expression per line) or `quick-commands.json`, then restart:

```sh
kubectl -n $NS edit configmap kubops
kubectl -n $NS rollout restart deployment/kubops
```

- Anchor each expression with `^…$`; an unanchored one matches anywhere in the command.
- An **empty allow-list permits every command**. It does not disable the shell.
- Output is stored in the journal, which every user can read. Consider removing `env` where pods hold secrets in variables.

**Disable the shell now**, in all namespaces (this affects every kubops instance in the cluster):

```sh
kubectl edit clusterrole kubops      # delete the pods/exec rule; effective without a restart
```

Make the same change in `deploy/kubops.yaml`, or the next apply brings it back.

## 7. Journal

**Check size and free space** regularly. Nothing rotates the file, and the volume is 1 Gi:

```sh
kubectl -n $NS exec deploy/kubops -- sh -c 'ls -lh /data/journal.jsonl; df -h /data'
```

**Back up** (do it before upgrades and archiving):

```sh
kubectl -n $NS exec deploy/kubops -- cat /data/journal.jsonl > journal-$(date +%F).jsonl
```

The file contains command output, so store it as sensitive data.

**Check integrity** with `/api/journal/verify` (section 2). `{"ok":false,"brokenAt":N}` points at entry `N`.
The check cannot see entries removed from the *end* of the file, nor a fully recomputed chain; compare with the
copy in your log stack for that.

**Archive and start a new file.** Do this with kubops stopped. Moving the file under a running kubops
breaks the hash chain of the new one.

```sh
kubectl -n $NS scale deployment/kubops --replicas=0
kubectl -n $NS wait --for=delete pod -l app=kubops --timeout=90s

IMAGE=$(kubectl -n $NS get deploy kubops -o jsonpath='{.spec.template.spec.containers[0].image}')
kubectl -n $NS apply -f - <<YAML
apiVersion: v1
kind: Pod
metadata: { name: kubops-journal-maint }
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext: { runAsNonRoot: true, runAsUser: 1000, fsGroup: 1000 }
  containers:
    - name: sh
      image: $IMAGE
      command: [sleep, "3600"]
      volumeMounts: [{ name: journal, mountPath: /data }]
  volumes:
    - name: journal
      persistentVolumeClaim: { claimName: kubops-journal }
YAML
kubectl -n $NS wait --for=condition=Ready pod/kubops-journal-maint --timeout=90s

ARCHIVE=journal-$(date +%F-%H%M).jsonl
kubectl -n $NS exec kubops-journal-maint -- cat /data/journal.jsonl > "$ARCHIVE"
kubectl -n $NS exec kubops-journal-maint -- sha256sum /data/journal.jsonl
shasum -a 256 "$ARCHIVE"             # sha256sum on Linux
```

**Continue only if both checksums match.** The next command deletes the journal from the volume:

```sh
kubectl -n $NS exec kubops-journal-maint -- rm /data/journal.jsonl
```

Then bring kubops back:

```sh
kubectl -n $NS delete pod kubops-journal-maint
kubectl -n $NS scale deployment/kubops --replicas=1
kubectl -n $NS rollout status deployment/kubops
```

## 8. Troubleshooting

Start here:

```sh
kubectl -n $NS describe pod -l app=kubops
kubectl -n $NS logs deploy/kubops --tail=100
kubectl -n $NS logs deploy/kubops --previous
```

| Symptom | Likely cause | Fix |
|---|---|---|
| Pod `Pending` | volume not bound, or no capacity | `kubectl -n $NS describe pvc kubops-journal`; check the StorageClass |
| `ImagePullBackOff` | tag not published, or registry access refused | check the CI run and the image tag; roll back |
| Crash: `KUBOPS_TOKENS entry must be…` | malformed Secret | section 5 |
| Crash: `invalid namespace name` | typo in `namespaces` | section 4 |
| Crash: `Invalid regular expression` | bad allow-list line | section 6 |
| Crash: JSON `SyntaxError` | damaged journal line, or invalid `quick-commands.json` | the stack trace tells which: archive the journal (section 7), or fix the ConfigMap |
| `OOMKilled` | large journal, read whole at startup | archive it (section 7), or raise the memory limit |
| `401 authentication required` | wrong token, or not restarted since the change | section 5 |
| `403 namespace "x" is not enabled in kubops` | missing from `namespaces`; often after a re-apply | section 4 |
| `403 … is forbidden: User "system:serviceaccount:…"` | RoleBinding missing, or its subject names the wrong namespace | section 4 |
| `403 command not allowed by KUBOPS_EXEC_ALLOWLIST` | working as configured | section 6 |
| `500` with `ENOSPC` | journal volume full | see below |
| Command times out | over 30 s (`KUBOPS_EXEC_TIMEOUT_MS`) | it may still be running in the pod; check before retrying |
| Everyone is `anonymous` | no tokens, and no proxy header | treat as exposed: section 9 |
| Tailscale problems | | section 11, troubleshooting |
| "Live usage unavailable" or no CPU and memory charts | metrics-server, permission or Prometheus | section 12, troubleshooting |

**Journal volume full.** kubops journals *after* acting, so a scale, restart or delete that returned `500`
may have happened. Check the real state with `kubectl` before retrying. Then archive the journal
(section 7), or enlarge the volume if its StorageClass allows expansion.

**kubops is down and you need to act.** Use `kubectl` directly; those actions are not in the kubops journal, so note them elsewhere:

```sh
kubectl -n shop get pods
kubectl -n shop rollout restart deployment/<name>
kubectl -n shop scale deployment/<name> --replicas=<n>
```

## 9. Security incident

1. **Contain.** Stop kubops, which also stops all access through it:
   ```sh
   kubectl -n $NS scale deployment/kubops --replicas=0
   ```
   If only one token leaked, rotating it (section 5) may be enough. Over Tailscale, removing the person or
   device from the tailnet (admin console) cuts their access at once, without a restart.
2. **Preserve the evidence.** Copy the journal using the maintenance pod from section 7, **without** the `rm` step.
   Keep the matching logs from your log stack.
3. **Investigate.** List changes, commands and rejected logins:
   ```sh
   jq -c 'select(.kind != "read") | {ts,user,clientIp,namespace,action,target,params,outcome}' "$ARCHIVE"
   ```
   `clientIp` comes from a forwarded header that a client can forge; do not rely on it alone.
4. **Rotate.** Replace all tokens, plus any application secret that appears in the output:
   ```sh
   jq -r 'select(.kind == "shell") | [.ts,.user,.target,.params.command] | @tsv' "$ARCHIVE"
   ```
5. **Restore.** Delete the maintenance pod, scale back to 1, run the health check.

## 10. Uninstall

Back up the journal first (section 7). Deleting the manifest deletes its volume claim, and usually the data with it.

```sh
kubectl get rolebinding -A --field-selector metadata.name=kubops    # every namespace granted
kubectl -n shop delete rolebinding kubops                           # repeat for each
kubectl -n $NS delete -f deploy/tailscale.yaml --ignore-not-found   # if you set up section 11
kubectl -n $NS delete -f deploy/kubops.yaml --ignore-not-found      # also deletes the cluster-wide ClusterRole
kubectl -n $NS delete secret kubops-tokens
```

If another kubops instance runs in this cluster, keep the ClusterRole: delete the other resources one by one.

## 11. Phone access over Tailscale

kubops gets a private HTTPS name on your tailnet, `https://kubops.<tailnet>.ts.net`, reachable only by the devices
your tailnet policy allows. Nothing is exposed on the internet. The Tailscale steps below are a summary: the
[operator docs](https://tailscale.com/kb/1236/kubernetes-operator) are the reference if a name or scope has changed.

### Once per tailnet (admin console)

1. **DNS**: enable MagicDNS and HTTPS certificates.
2. **Access controls**: let the operator own the `tag:k8s` devices it creates, and let only the on-call group reach them:
   ```json
   "groups":    { "group:oncall": ["alice@example.com", "bob@example.com"] },
   "tagOwners": { "tag:k8s-operator": [], "tag:k8s": ["tag:k8s-operator"] },
   "grants":    [ { "src": ["group:oncall"], "dst": ["tag:k8s"], "ip": ["tcp:443"] } ]
   ```
   Merge these into your existing policy. Other `tag:k8s` services become reachable by the group too: give kubops its
   own tag with the `tailscale.com/tags` annotation in `deploy/tailscale.yaml` if that is too wide.
3. **OAuth client** (Settings › OAuth clients): tag `tag:k8s-operator`, with the scopes the operator docs list. Keep
   the client ID and secret for the next step.

### Once per cluster

```sh
helm repo add tailscale https://pkgs.tailscale.com/helmcharts
helm repo update
read -s TS_CLIENT_SECRET                 # paste the secret: keeps it out of your shell history
helm upgrade --install tailscale-operator tailscale/tailscale-operator \
  --namespace tailscale --create-namespace \
  --set-string oauth.clientId=<client id> \
  --set-string oauth.clientSecret="$TS_CLIENT_SECRET" \
  --wait
kubectl -n tailscale get pods            # operator Running
```

Keep the `tailscale` namespace: the NetworkPolicy in `deploy/tailscale.yaml` admits only pods from it.

### Expose kubops

```sh
kubectl -n $NS apply -f deploy/tailscale.yaml
kubectl -n $NS get ingress kubops        # ADDRESS shows kubops.<tailnet>.ts.net after a minute
```

The first HTTPS request can take up to a minute while the certificate is issued.

Check that nothing else in the cluster can reach kubops any more (needs a CNI that enforces NetworkPolicy):

```sh
kubectl -n default run np-check --rm -it --restart=Never --image=curlimages/curl -- \
  curl -sS -m 5 http://kubops.$NS.svc/api/healthz       # must time out
```

If it answers, the identity header in the next step could be forged from inside the cluster: keep tokens.

### On each phone

1. Install the Tailscale app and sign in to the tailnet.
2. With Tailscale on, open `https://kubops.<tailnet>.ts.net`, and add it to the home screen.
3. With tokens still enabled, sign in once with the person's token as before.

### Optional: identify users by their Tailscale login

Drop tokens: the journal then records each person's tailnet login. Do this only once the NetworkPolicy check above
times out, and only if kubops has no other way in (no other Ingress, LoadBalancer or NodePort).

```sh
kubectl -n $NS set env deployment/kubops KUBOPS_USER_HEADER=tailscale-user-login
kubectl -n $NS get secret kubops-tokens -o yaml > kubops-tokens.backup.yaml    # holds secrets: store it safely
kubectl -n $NS delete secret kubops-tokens
kubectl -n $NS rollout restart deployment/kubops
kubectl -n $NS rollout status deployment/kubops
kubectl -n $NS logs deploy/kubops | grep 'kubops listening'                     # "auth":"header:tailscale-user-login"
```

Then open a few screens on the phone and check the journal:

```sh
kubectl -n $NS exec deploy/kubops -- tail -n 5 /data/journal.jsonl | jq -r .user  # tailnet logins, not "anonymous"
```

If you see `anonymous`, the header is not reaching kubops: roll back at once (below). Devices with a tag, rather
than a person's login, carry no login and show as `anonymous` too.

### Roll back

```sh
kubectl -n $NS apply -f kubops-tokens.backup.yaml                              # if you dropped tokens
kubectl -n $NS set env deployment/kubops KUBOPS_USER_HEADER=x-forwarded-user
kubectl -n $NS rollout restart deployment/kubops
kubectl -n $NS delete -f deploy/tailscale.yaml                                 # to stop Tailscale access entirely
```

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Ingress has no ADDRESS | operator not running, or OAuth client refused | `kubectl -n tailscale logs deploy/operator`; check the client's tag and scopes |
| Phone cannot resolve `kubops.<tailnet>.ts.net` | Tailscale off on the phone, or MagicDNS disabled | turn Tailscale on; check DNS settings in the admin console |
| Name resolves, connection refused or times out | tailnet policy does not let this person reach `tag:k8s` | check `groups` and `grants`; the admin console's access preview helps |
| Proxy reaches nothing (502 or timeout) | proxies not in the `tailscale` namespace, so the NetworkPolicy blocks them | `kubectl get pods -A -l tailscale.com/managed=true`; fix the namespace in the policy |
| Certificate warning | HTTPS certificates disabled, or first request still in progress | enable HTTPS in the admin console; retry after a minute |
| Everyone is `anonymous` after dropping tokens | header not passed, or a re-apply reset `KUBOPS_USER_HEADER` | roll back, then check the env var |

## 12. CPU and memory usage

Live usage needs metrics-server in the cluster; the charts also need Prometheus. See the
[README](../README.md#resource-usage) for what is shown and the queries used.

### Live usage (metrics-server)

```sh
kubectl get apiservice v1beta1.metrics.k8s.io           # AVAILABLE must be True
kubectl top pods -n shop                                # what kubops will show
kubectl auth can-i list pods.metrics.k8s.io -n shop --as=system:serviceaccount:$NS:kubops   # yes
```

If the API service is missing, install metrics-server (below). If `can-i` says no, add the rule
(section 3, upgrade).

### Install metrics-server

metrics-server is cluster-wide and serves `kubectl top` and every HorizontalPodAutoscaler too, so install it
once per cluster, with cluster-admin rights, and check first that nobody already runs it:

```sh
kubectl get apiservice v1beta1.metrics.k8s.io           # NotFound = not installed
kubectl get deploy -A | grep -i metrics-server
```

Where it may already be:

| Cluster | metrics-server |
|---|---|
| GKE, AKS | installed and managed by the provider: don't install another one |
| k3s, RKE2 | bundled |
| minikube | `minikube addons enable metrics-server` |
| EKS, kubeadm, kind, Docker Desktop | install it yourself, as below |

**Install** with the project's release manifest, pinned to a version (v0.9.2 is the latest at the time of
writing; see the releases of `kubernetes-sigs/metrics-server` on GitHub). It creates its Deployment,
Service and RBAC in `kube-system`, and registers the `v1beta1.metrics.k8s.io` API service:

```sh
MS_VERSION=v0.9.2
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/download/$MS_VERSION/components.yaml
kubectl -n kube-system rollout status deployment/metrics-server
kubectl wait --for=condition=Available apiservice/v1beta1.metrics.k8s.io --timeout=2m
kubectl top nodes                                       # numbers, after up to a minute
```

Or with Helm, if your cluster add-ons are managed that way (chart repository
`https://kubernetes-sigs.github.io/metrics-server/`):

```sh
helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm upgrade --install metrics-server metrics-server/metrics-server -n kube-system
```

**Kubelets with self-signed certificates** (kind, Docker Desktop, many kubeadm and lab clusters): the pod
runs but never becomes ready, and its log shows `x509: cannot validate certificate … doesn't contain any IP
SANs`. The proper fix is kubelet serving certificates signed by the cluster CA (kubeadm's
`serverTLSBootstrap: true`). On a test cluster you can instead skip the check; metrics-server then trusts
whatever answers on the kubelet port:

```sh
kubectl -n kube-system patch deployment metrics-server --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
# Helm: add  --set 'args={--kubelet-insecure-tls}'
```

Re-applying the manifest removes that flag: patch again after an upgrade.

**Upgrade** by applying the manifest of the newer version (or `helm upgrade`). **Uninstall** with
`kubectl delete -f` on the same URL, only if you installed it: `kubectl top` and every autoscaler in the
cluster stop working, and kubops says "Live usage unavailable".

Once the API service is `Available`, reopen kubops: the app cards show CPU and memory, with no kubops restart.

### History (Prometheus)

kubops needs a Prometheus that scrapes the kubelets' cAdvisor endpoint (`container_cpu_usage_seconds_total`,
`container_memory_working_set_bytes` with `namespace`, `pod` and `container` labels), which kube-prometheus-stack
and most Prometheus setups do by default. Find its in-cluster address, check it from the kubops namespace, then
set it:

```sh
kubectl get svc -A | grep -i prometheus                  # e.g. prometheus-server in monitoring
kubectl -n $NS run promcheck --rm -it --restart=Never --image=curlimages/curl -- \
  curl -s 'http://prometheus-server.monitoring.svc/api/v1/query?query=count(container_memory_working_set_bytes{namespace="shop"})'
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"prometheus-url":"http://prometheus-server.monitoring.svc"}}'
kubectl -n $NS rollout restart deployment/kubops
kubectl -n $NS logs deploy/kubops | grep 'kubops listening'          # "history":"prometheus"
```

A path prefix is allowed (`http://host/prometheus`): kubops appends `/api/v1/query_range`. If Prometheus
needs a bearer token, create the `kubops-prometheus` Secret and uncomment the matching lines in
`deploy/kubops.yaml`. If a NetworkPolicy guards Prometheus, allow traffic from the kubops pod.

To turn history off, set `prometheus-url` back to `""` and restart.

### Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| "Live usage unavailable: no metrics API" | metrics-server not installed or not ready | `kubectl get apiservice v1beta1.metrics.k8s.io`; install it (above) |
| metrics-server pod not ready, log shows `x509` | kubelet certificates are self-signed | see "Kubelets with self-signed certificates" above |
| API service `False (FailedDiscoveryCheck)`, `context deadline exceeded` | the API server cannot reach the metrics-server pod on port 10250 | allow it in firewalls and NetworkPolicies (common on EKS with custom security groups) |
| `kubectl top` says `metrics not available yet` | just installed | wait a minute; metrics-server needs one scrape of each kubelet |
| "Live usage unavailable: kubops may not read metrics.k8s.io pods" | ClusterRole lacks the rule | section 3, upgrade |
| Usage shows for pods but not for an app | the app's selector does not match its pods' labels | `kubectl -n shop get deploy <name> -o jsonpath='{.spec.selector}'` |
| "History is off" on the app screen | `prometheus-url` empty, or not restarted since | set it, then restart |
| `502 Prometheus unreachable` | wrong URL, DNS, or a NetworkPolicy | run the `promcheck` command above |
| `502 Prometheus: …` | Prometheus refused the query (auth, bad URL path) | the message is Prometheus's own; check the token and the path prefix |
| `504` | Prometheus took over 10 s | retry with a shorter range; check Prometheus load |
| "No data for this period" | the cAdvisor series are not scraped, or carry other label names | run the `count(...)` query above; empty means Prometheus does not have them |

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

## Know before you operate

- **Re-applying `kubops.yaml` resets the ConfigMap**, including `namespaces` (back to `""`) and the
  allow-list. It also recreates the home RoleBinding. Use `set image` for routine upgrades (section 3).
- **No `kubops-tokens` Secret means no login.** The Secret is optional in the manifest, so kubops starts
  without it and trusts the `x-forwarded-user` header. Only run that way behind an auth proxy.
- **Do not let kubops operate its own namespace.** The "Env" quick command run on the kubops pod prints
  every user's token, and the journal keeps the output. Section 1 avoids this.
- **Configuration is read at startup.** Restart after any ConfigMap or Secret change.
- **One replica only**, and each restart is a short outage: the journal is a single file on a ReadWriteOnce volume.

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

Then run the health check. Expose the service through an HTTPS Ingress, since tokens travel in a request header, or keep it private and reach it over Tailscale (`deploy/tailscale.yaml`, README "Phone access over Tailscale").

## 2. Health check

```sh
kubectl -n $NS get deploy,pod -l app=kubops
kubectl -n $NS get pvc kubops-journal
kubectl -n $NS logs deploy/kubops | grep 'kubops listening'
```

The startup line must show `"auth":"token"` (or `header:…` if you use a proxy), the expected `namespaces`,
and an `execAllowlist` count above 0 (0 means any command is allowed).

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

**The manifest itself changed:** review the diff, apply, then restore your local settings.

```sh
kubectl -n $NS get configmap kubops -o yaml > kubops-configmap.backup.yaml
kubectl -n $NS diff -f deploy/kubops.yaml
kubectl -n $NS apply -f deploy/kubops.yaml
kubectl -n $NS delete rolebinding kubops
kubectl -n $NS patch configmap kubops --type merge -p '{"data":{"namespaces":"shop,payments"}}'
# also restore exec-allowlist and quick-commands.json if you had customised them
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
   If only one token leaked, rotating it (section 5) may be enough.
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
kubectl -n $NS delete -f deploy/kubops.yaml --ignore-not-found      # also deletes the cluster-wide ClusterRole
kubectl -n $NS delete secret kubops-tokens
```

If another kubops instance runs in this cluster, keep the ClusterRole: delete the other resources one by one.

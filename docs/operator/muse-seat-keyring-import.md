# Muse seat keyring import (operator runbook)

The muse provider runs on an enrolled seat, not an API key. cv never enrolls,
logs in or runs OAuth. The seat is enrolled offline on the operator
workstation, then copied once into the `transpose-cv-seat-keyring` PVC.
Secret values are never printed, logged or committed.

## Contract

- Keyring directory in the pod: `/keyring/runtime` (`SENTROPIC_LLM_MESH_KEYRING_DIR`),
  exactly `0700`, files `0600` (normalized by the `seat-keyring-perms` init container).
- Master key: the `.key` file inside the keyring directory.
  `SENTROPIC_LLM_MESH_KEYRING_KEY` is left unset.
- Routing subject: `LLM_SEAT_OWNER_SCOPE_REF=tenant-cv:transposition`,
  `LLM_SEAT_PRINCIPAL_REF=cv-api` (`k8s/config.yaml`).
- One writer: the single api replica (`replicas: 1`, `Recreate`, RWO PVC).
  The llm-mesh custodian refreshes the muse grant in place.
- One refresh holder per grant: the seat is a dedicated PROD device login,
  never a copy of a workstation `muse` CLI grant.
- Until an active muse account exists for the owner scope, muse is not listed
  by `GET /api/models`; the other providers are unaffected.

## 1. Enroll (operator workstation)

`@sentropic/llm-mesh` >= 0.38.11. The owner approves the device login.

```sh
install -d -m 0700 ~/.sentropic/cv-muse-keyring
llm-mesh-enroll enroll --provider muse-code \
  --keyring-dir ~/.sentropic/cv-muse-keyring \
  --owner-scope tenant-cv:transposition \
  --label "CV Transposition PROD 1"
llm-mesh-enroll list --keyring-dir ~/.sentropic/cv-muse-keyring
llm-mesh-enroll probe --provider muse-code \
  --keyring-dir ~/.sentropic/cv-muse-keyring \
  --account <account-id> --model muse-ember-1.0 --effort low
```

`list` must show exactly one `muse` account, status `active`, owner scope
`tenant-cv:transposition`.

## 2. Import (OVH kubeconfig for namespace `transpose-cv`)

```sh
set -euo pipefail
NS=transpose-cv
SRC=~/.sentropic/cv-muse-keyring
LIVE_SHA=$(kubectl -n $NS get deploy/transpose-cv-api \
  -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://')

kubectl -n $NS scale deploy/transpose-cv-api --replicas=0
kubectl -n $NS wait --for=delete pod -l app.kubernetes.io/component=api --timeout=180s

# Ephemeral Secret from the keyring files (never `apply`).
kubectl -n $NS create secret generic transpose-cv-seat-keyring-import \
  $(find "$SRC" -maxdepth 1 -type f -printf '--from-file=%p ')

sed "s/REPLACE_WITH_LIVE_API_SHA/$LIVE_SHA/" k8s/operator/muse-seat-keyring-import-job.yaml \
  | kubectl create -f -
kubectl -n $NS wait --for=condition=complete job/transpose-cv-seat-keyring-import --timeout=180s \
  || kubectl -n $NS logs job/transpose-cv-seat-keyring-import
kubectl -n $NS logs job/transpose-cv-seat-keyring-import

# Always clean up, even after a failure.
kubectl -n $NS delete job/transpose-cv-seat-keyring-import --ignore-not-found
kubectl -n $NS delete secret/transpose-cv-seat-keyring-import --ignore-not-found
kubectl -n $NS scale deploy/transpose-cv-api --replicas=1
kubectl -n $NS rollout status deploy/transpose-cv-api --timeout=6m
```

## 3. Verify

`curl -s https://transpose-cv.sent-tech.ca/api/models` lists `muse`
(`muse-ember-1.0`). If it does not, read the api log line
`muse seat unavailable` (it carries only `errorName` / `errorCode`).

## Rollback

Remove the three seat variables from `k8s/config.yaml` (muse disappears), or
delete the account files from the PVC. The API-key providers do not depend on
the keyring.
